import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkHash, git } from './git.mjs'
import { status } from './read.mjs'
import { protectUntracked, reachableCommit } from './revision-actions.mjs'

export const batchKinds = ['cherryPickMany','revertMany']

function ensureClean(s, d) {
  if (!s.head || !s.branch) throw new Error('请先切换到已有提交的本地分支')
  if (s.head !== d.head || s.branch !== d.branch) throw new Error('分支或提交已变化，请刷新后重新确认')
  if (s.operation || s.files.some(f => f.conflict)) throw new Error('请先完成或中止当前 Git 操作并解决冲突')
  if (s.files.length) throw new Error('批量操作需要干净的工作区，请先提交或贮藏更改（包括未跟踪文件）')
}

// Keep Git's sequencer in charge of the entire operation, including conflicts.
// Only translate Git's generated message. Never interpolate commit data into the command.
function translateRevert() {
  const fs = require('node:fs')
  const file = process.argv[1]
  if (require('node:path').basename(file) !== 'COMMIT_EDITMSG') process.exit(1)
  const msg = fs.readFileSync(file, 'utf8')
    .replace(/^Revert "(.*)"\r?$/m, '回退提交：$1')
    .replace(/^This reverts commit ([0-9a-f]{40,64})\.\r?$/m, '回退 $1 的更改。')
  fs.writeFileSync(file, msg)
}

const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
const node = process.platform === 'win32' ? process.execPath.replaceAll('\\','/') : process.execPath
const editor = quote(node) + ' -e ' + quote('(' + translateRevert.toString() + ')()')

// Git removes this worktree-local marker with its sequence. Do not change
// messages for a revert begun by the user in another client.
async function marker(root) {
  return join((await git(root,['rev-parse','--absolute-git-dir'])).trimEnd(),'sequencer','openidea-zh')
}

export async function batchRevertOptions(root) {
  if (existsSync(await marker(root))) return {editor}
}

export async function batchAction(root, s, d) {
  if (!batchKinds.includes(d.kind)) throw new Error('不支持的批量操作')
  ensureClean(s,d)
  const {hashes} = d
  if (!Array.isArray(hashes) || hashes.length < 2 || hashes.length > 50 || new Set(hashes).size !== hashes.length) {
    throw new Error('请选择 2 至 50 个不同的提交')
  }
  for (const hash of hashes) checkHash(hash)
  if (d.confirm !== hashes.join(',')) throw new Error('请再次确认提交及执行顺序')
  const [flags,others] = await Promise.all([
    git(root,['ls-files','-v','-z']), git(root,['ls-files','--others','--directory','-z'])
  ])
  if (/(?:^|\0)[a-zS] /.test(flags)) throw new Error('索引中有跳过工作区检查的文件，无法安全执行批量操作')
  // Check every target before touching HEAD. Limit concurrent Git processes.
  for (let i=0; i<hashes.length; i+=4) {
    const group = await Promise.all(hashes.slice(i,i+4).map(hash => reachableCommit(root,hash)))
    for (const commit of group) {
      if (commit.parents.length > 1) throw new Error('批量操作不支持合并提交，请单独选择主线父提交')
      if (others) await protectUntracked(root,commit.hash,commit.parents[0])
    }
  }
  ensureClean(await status(root),d)
  const pick = d.kind === 'cherryPickMany'
  try {
    if (pick) await git(root,['cherry-pick',...hashes])
    else await git(root,['revert','--edit',...hashes],{editor})
  } catch (e) {
    const current = await status(root)
    const action = pick ? '批量拣选' : '批量回退'
    if (current.operation === (pick ? 'cherry-pick' : 'revert')) {
      let warning = ''
      if (!pick) {
        try {
          await writeFile(await marker(root),'',{flag:'wx'})
        } catch {
          warning = '无法保存语言设置，继续时 Git 可能使用默认回退说明。\n'
        }
      }
      throw new Error(action + '已暂停，请检查并解决冲突、暂存后继续，或跳过当前提交、中止整个操作。\n' + warning + e.message)
    }
    throw new Error(action + '未完成，请检查提交历史和工作区状态。\n' + e.message)
  }
  return {count:hashes.length}
}
