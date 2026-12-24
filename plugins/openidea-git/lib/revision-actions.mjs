import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkHash, git, containingRef, reachableCommit } from './git.mjs'
export { reachableCommit }
import { checkWorkFile, status } from './read.mjs'

export const revisionKinds = [
  'previewReset', 'resetCommit', 'revertCommit', 'cherryPick', 'checkoutCommit',
  'undoCommit', 'rewordCommit', 'continueOperation', 'abortOperation', 'skipOperation',
  'dropCommit', 'rebaseOntoCommit', 'squashCommits', 'fixupCommit', 'squashInto',
  'previewRebase', 'interactiveRebase'
]
const changed = '仓库、分支或提交已变化，请刷新后重新确认'

// --hard also removes ignored and untracked files obstructing a checkout.
// Do not use --exclude-standard here: even ignored build/local settings count.
export async function protectUntracked(root, destination, current) {
  const others = (await git(root, ['ls-files', '--others', '-z'])).split('\0').filter(Boolean)
  if (!others.length) return
  const affected = current
    ? ['diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', current, destination, '--']
    : ['ls-tree', '-r', '--name-only', '-z', destination]
  const normalize = path => process.platform === 'win32' ? path.toLowerCase() : path
  const occupied = new Set(), parents = new Set()
  for (const item of others) {
    const path = normalize(item.replace(/\/$/, ''))
    occupied.add(path)
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) parents.add(path.slice(0,i))
  }
  for (const file of (await git(root, affected)).split('\0')) {
    const path = normalize(file)
    if (parents.has(path)) throw new Error('操作会覆盖含有未跟踪或忽略文件的目录，请先移走：' + file)
    for (let name = path; name; name = name.slice(0,Math.max(0,name.lastIndexOf('/')))) {
      if (occupied.has(name)) throw new Error('操作会覆盖未跟踪或忽略的文件，请先移走：' + file)
    }
  }
}

async function resetPreview(root, s, hash, hard) {
  const [index, commits] = await Promise.all([
    git(root, ['ls-files', '--stage', '-v', '-z']),
    git(root, ['rev-list', '--count', hash + '..' + s.head, '--'])
  ])
  if (hard && /(?:^|\0)[a-zS] /.test(index)) {
    throw new Error('索引包含跳过工作区检查的文件，无法安全执行硬重置')
  }
  const tracked = s.files.filter(f => f.x !== '?')
  const signature = createHash('sha256').update(JSON.stringify([root,s.head,s.branch,hash,index,s.files]))
  for (const f of tracked) {
    if (f.y === ' ' || f.y === 'D') continue
    if (!await checkWorkFile(root, f.path)) throw new Error(changed)
    // Hash the actual bytes, including binary files and same-size edits.
    const bytes = createHash('sha256')
    for await (const chunk of createReadStream(join(root, f.path))) bytes.update(chunk)
    signature.update(bytes.digest())
  }
  return {stamp:signature.digest('hex'), commits:Number(commits), tracked:tracked.length,
    staged:tracked.filter(f => f.x !== ' ').length, untracked:s.files.length-tracked.length}
}

function message(text) {
  if (typeof text !== 'string' || !text.trim() || text.includes('\0') || text.length > 20000) {
    throw new Error('请填写有效的提交说明')
  }
  return text
}

async function unpublished(root, target) {
  if (await containingRef(root, target, ['refs/remotes'])) {
    throw new Error('所选提交已在远程跟踪分支上，请使用回退提交，避免改写已发布的历史')
  }
}

async function verifyHead(root, s) {
  const [head, branch] = await Promise.all([
    git(root, ['rev-parse','--verify','HEAD']),
    git(root, ['symbolic-ref','--quiet','HEAD'], {allow:[0,1]})
  ])
  if (head.trim() !== s.head || branch.trim() !== (s.branch ? 'refs/heads/' + s.branch : '')) throw new Error(changed)
}

function confirmed(d) {
  if (d.confirm !== d.hash) throw new Error('请再次确认目标提交')
}

async function finishOperation(root, s, d) {
  const op = s.operation
  const flag = {abortOperation:'--abort', continueOperation:'--continue', skipOperation:'--skip'}[d.kind]
  if (!['merge','rebase','revert','cherry-pick'].includes(op) || op !== d.operation) {
    throw new Error('当前 Git 操作不受支持或已变化，请刷新后重试')
  }
  if (flag === '--skip' && op === 'merge') throw new Error('不能跳过合并')
  if (flag === '--continue' && s.files.some(f => f.conflict)) throw new Error('请先解决冲突并暂存已解决的文件')
  const options = op === 'revert' && flag !== '--abort'
    ? await (await import('./batch.mjs')).batchRevertOptions(root) : undefined
  await git(root, [op,flag], options)
}

async function rewrite(root, s, d, commit) {
  const {hash,parents} = commit
  confirmed(d)
  if (!s.branch) throw new Error('请先切换到本地分支')
  const run = args => git(root, args)
  const onto = d.kind === 'rebaseOntoCommit'
  if (onto) {
    const base = (await git(root, ['merge-base', hash, s.head], {allow:[0,1]})).trim()
    if (!base) throw new Error('所选提交与当前分支没有共同历史，无法变基')
    if (base === s.head) {
      await verifyHead(root, s)
      await run(['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', hash])
      return
    }
    if (base === hash) throw new Error('所选提交已在当前分支上')
  } else {
    const common = (await git(root, ['merge-base', hash, s.head], {allow:[0,1]})).trim()
    if (common !== hash) throw new Error('所选提交不在当前分支上')
    if (parents.length > 1) throw new Error('不能改写合并提交')
    if (d.kind === 'squashCommits' && hash === s.head) throw new Error('请选中至少两个提交的起点')
    if (d.kind === 'dropCommit' && !parents.length) throw new Error('不能丢弃根提交')
    await unpublished(root, hash)
  }
  const range = hash + '..' + s.head
  if (await run(['rev-list', '--merges', '--max-count=1', range, '--'])) {
    throw new Error('提交范围包含合并记录，不能自动改写')
  }
  if (onto) {
    const oldest = (await run(['rev-list', '--reverse', range, '--'])).split(/\r?\n/)[0]
    if (!oldest) throw new Error(changed)
    await unpublished(root, checkHash(oldest))
  }
  if (d.kind === 'squashCommits') {
    // Construct the replacement without moving HEAD or touching the index.
    // update-ref compares the original tip atomically before publishing it.
    const tree = checkHash((await run(['rev-parse',s.head+'^{tree}'])).trim())
    const id = await git(root, ['commit-tree',tree,...(parents.length ? ['-p',parents[0]] : []),'-F','-'],
      {input:message(d.message)})
    await verifyHead(root, s)
    await run(['update-ref','-m','压缩提交','refs/heads/'+s.branch,checkHash(id.trim()),s.head])
  } else {
    await protectUntracked(root, onto ? hash : parents[0])
    await verifyHead(root, s)
    await run(['-c','rebase.updateRefs=false','rebase','--no-autostash','--no-fork-point',
      ...(onto ? [] : ['--onto',parents[0]]),hash])
  }
}

async function replayRange(root, s, commit) {
  if (!s.branch || commit.parents.length !== 1) throw new Error('变基起点须为当前分支上有一个父提交的记录')
  const data = await git(root, ['log','--no-show-signature','--no-notes','--first-parent',
    '--max-count=50','-z','--format=%H%x00%P%x00%s%x00%B',commit.parents[0]+'..'+s.head,'--'])
  const fields = data.split('\0')
  const commits = []
  for (let i=0; i<fields.length-1; i+=4) {
    const [hash,parents,subject,body] = fields.slice(i,i+4)
    if (!parents || parents.includes(' ')) throw new Error('交互式变基不支持根提交或合并记录')
    commits.push({hash:checkHash(hash),subject,message:body.trimEnd()})
  }
  if (commits.at(-1)?.hash !== commit.hash) throw new Error('请选择当前分支最近 50 条线性提交中的起点')
  await unpublished(root, commit.hash)
  return commits.reverse()
}

function replayPlan(commits, plan) {
  const available = new Set(commits.map(c=>c.hash))
  if (!Array.isArray(plan) || plan.length !== available.size) throw new Error('变基计划与提交范围不一致')
  const groups = [], drops = []
  for (const item of plan) {
    if (!available.delete(item?.hash)) throw new Error('变基计划包含重复或无效的提交')
    const {hash,action} = item
    if (action === 'drop') drops.push('drop '+hash)
    else if (action === 'pick' || action === 'reword') {
      groups.push({hashes:[hash],text:action==='reword'?message(item.message):''})
    } else if (action === 'fixup' || action === 'squash') {
      const group = groups.at(-1)
      if (!group) throw new Error('压缩或修正提交之前必须保留一个目标提交')
      group.hashes.push(hash)
      if (action === 'squash') group.text=message(item.message)
    } else throw new Error('不支持的变基步骤')
  }
  if (!groups.length) throw new Error('变基必须至少保留一个提交')
  // Git opens one editor at the end of a run of squash/fixup commands.
  const todo = [], messages = []
  for (const {hashes,text} of groups) {
    hashes.forEach((hash,i)=>{
      const edit = text && i===hashes.length-1
      const command = i===0 ? (edit?'reword':'pick') : (edit?'squash':'fixup')
      todo.push(command+' '+hash)
    })
    if (text) messages.push(text.trimEnd()+'\n')
  }
  return {todo:todo.concat(drops).join('\n')+'\n',messages}
}

// This helper only copies prevalidated data. Neither commit subjects nor
// messages become commands in the shell, the editor source or Git's todo.
const replayEditor = `
const fs = require('node:fs')
const path = require('node:path')
const [kind, file] = process.argv.slice(2)
const name = path.join(__dirname, 'plan.json')
const plan = JSON.parse(fs.readFileSync(name, 'utf8'))
const todo = kind === 'todo'
if (path.basename(file) !== (todo ? 'git-rebase-todo' : 'COMMIT_EDITMSG')) process.exit(1)
const text = todo ? plan.todo : plan.messages.shift()
if (!text) process.exit(1)
if (todo) plan.todo = ''
fs.writeFileSync(file, text)
fs.writeFileSync(name, JSON.stringify(plan))
`

async function replay(root, s, base, plan) {
  // Replay in a private detached worktree. A conflict or editor failure
  // cannot leave the user's active worktree midway through the rebase.
  const dir = await mkdtemp(join(tmpdir(),'openidea-rebase-'))
  const tree = join(dir, 'replay')
  const helper = join(dir,'editor.cjs')
  const data = join(dir,'plan.json')
  const quote = path => "'" + (process.platform==='win32'?path.replaceAll('\\','/'):path).replaceAll("'", "'\\''") + "'"
  const command = quote(process.execPath)+' '+quote(helper)
  let result
  try {
    await writeFile(helper,replayEditor)
    await writeFile(data,JSON.stringify(plan))
    await git(root,['worktree','add','-q','--detach',tree,s.head])
    try {
      await git(tree,['-c','rebase.updateRefs=false','-c','rebase.autoStash=false',
        'rebase','--interactive','--force-rebase','--no-autosquash','--no-rebase-merges','--no-fork-point',base],
        {editor:command+' message',sequenceEditor:command+' todo'})
      const pending = JSON.parse(await readFile(data,'utf8'))
      if (pending.todo || pending.messages.length) throw new Error('提交说明未完整应用')
      result=checkHash((await git(tree,['rev-parse','HEAD'])).trim())
    } catch (error) {
      throw new Error('交互式变基未完成，当前分支和工作区未改动。\n'+error.message)
    } finally {
      await git(root,['worktree','remove','--force',tree])
    }
  } finally {
    await rm(dir,{recursive:true,force:true,maxRetries:3})
  }
  const now=await status(root)
  if (now.operation || now.files.some(f=>f.x!=='?')) throw new Error(changed)
  await protectUntracked(root,result)
  await verifyHead(root,s)
  await git(root,['reset','--keep',result,'--'])
}

export async function revisionAction(root, s, d) {
  const {kind,hash} = d
  if (!revisionKinds.includes(kind)) throw new Error('不支持的提交操作')
  if (s.head !== d.head || s.branch !== d.branch) throw new Error(changed)
  if (['continueOperation','abortOperation','skipOperation'].includes(kind)) {
    await finishOperation(root, s, d)
    return {}
  }
  if (s.operation || s.files.some(f => f.conflict)) throw new Error('请先完成或中止当前 Git 操作并解决冲突')
  if (!s.head) throw new Error('当前分支尚无提交')
  const commit = await reachableCommit(root, hash)
  const {parents} = commit
  const run = args => git(root, args)
  if (kind === 'previewReset') return resetPreview(root, s, hash)
  if (kind === 'resetCommit') {
    if (!s.branch) throw new Error('请先切换到本地分支')
    const {mode} = d
    if (!['soft','mixed','hard','keep'].includes(mode)) throw new Error('未知重置方式')
    if (mode === 'hard') confirmed(d)
    if (mode === 'hard' || mode === 'keep') await protectUntracked(root, hash)
    const current = await status(root)
    if (current.operation || current.files.some(f=>f.conflict) ||
        (await resetPreview(root, current, hash, mode === 'hard')).stamp !== d.stamp) {
      throw new Error('已暂存内容或工作区已变化，请重新确认重置')
    }
    await verifyHead(root, s)
    await run(['reset','--'+mode,hash,'--'])
  } else if (kind === 'checkoutCommit') {
    await verifyHead(root, s)
    await run(['switch','--detach','--no-overwrite-ignore',hash])
  } else if (kind === 'fixupCommit' || kind === 'squashInto') {
    const common = (await git(root, ['merge-base',hash,s.head], {allow:[0,1]})).trim()
    if (!s.branch || common !== hash) throw new Error('请选择当前本地分支历史中的提交')
    if (!s.files.some(f=>![' ', '?'].includes(f.x))) throw new Error('暂存区没有可提交的文件')
    const tree = (await run(['write-tree'])).trim()
    if (d.tree !== tree) throw new Error('暂存区已变化，请重新确认')
    await verifyHead(root, s)
    if (kind === 'fixupCommit') await run(['commit','--fixup='+hash])
    else await git(root, ['commit','--squash='+hash,'-F','-'], {input:message(d.message)})
  } else if (kind === 'undoCommit' || kind === 'rewordCommit') {
    if (!s.branch || hash !== s.head) throw new Error('请选择当前本地分支的最新提交')
    await unpublished(root, hash)
    await verifyHead(root, s)
    if (kind === 'undoCommit') {
      if (!parents.length) throw new Error('初始提交没有父提交，无法撤销')
      await run(['reset','--soft',parents[0],'--'])
    } else {
      await git(root, ['commit','--amend','--only','--allow-empty','-F','-'], {input:message(d.message)})
    }
  } else {
    if (s.files.some(f => f.x !== '?')) throw new Error('请先提交或贮藏已跟踪文件的改动')
    if (kind === 'previewRebase' || kind === 'interactiveRebase') {
      const commits = await replayRange(root, s, commit)
      if (kind === 'previewRebase') return {commits}
      confirmed(d)
      await replay(root, s, parents[0], replayPlan(commits, d.plan))
      return {}
    }
    if (['dropCommit','rebaseOntoCommit','squashCommits'].includes(kind)) {
      await rewrite(root, s, d, commit)
      return {}
    }
    const merge = parents.length > 1
    if (merge && (!Number.isInteger(d.mainline) || d.mainline < 1 || d.mainline > parents.length)) {
      throw new Error('请选择合并提交的主线父提交')
    }
    const parent = parents[merge ? d.mainline - 1 : 0]
    const args = [...(merge ? ['-m',String(d.mainline)] : []),hash]
    const pick = kind === 'cherryPick'
    if (pick || parent) await protectUntracked(root, pick ? hash : parent, pick ? parent : hash)
    await verifyHead(root, s)
    if (pick) {
      await run(['cherry-pick',...args])
    } else {
      const input = message(d.message ?? ('回退提交：' + (commit.subject || hash.slice(0,8)) + '\n\n回退 ' + hash + ' 的更改。'))
      await run(['revert','--no-commit',...args])
      await git(root, ['commit','-F','-'], {input})
    }
  }
  return {}
}
