import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { git, checkPath } from './git.mjs'
import { checkWorkFile } from './read.mjs'
import { commitPaths } from './commit-paths.mjs'
import { stashPaths } from './stash-paths.mjs'
import { preferences } from './preferences.mjs'

export const pathActions = ['addPaths','unstagePaths','commitPaths','stashPaths','trackPaths','untrackPaths']
export const pathGroups = ['tracked','untracked']

const indexCommands = {
  addPaths: ['add','-A'],
  unstagePaths: ['reset','-q','-N'],
  trackPaths: ['add','-N'],
  untrackPaths: ['reset','-q']
}

// A staged addition may look clean because of Git's stat cache or an
// assume-unchanged flag. Never discard that index entry on status alone.
async function verifyAdditions(root, selected, index) {
  const added = selected.filter(f=>f.x==='A')
  if (!added.length) return
  const objects = new Map()
  const records = index.split('\0')
  for (let i=0; i+1<records.length; i+=2) {
    const [, , , id, kind] = records[i].split(' ')
    if (kind==='A') objects.set(records[i+1],id)
  }
  // --stdin-paths accepts C-quoted paths, including paths containing line breaks.
  const input = added.map(f=>JSON.stringify(f.path)+'\n').join('')
  const hashes = (await git(root,['hash-object','--stdin-paths'],{input})).trim().split(/\r?\n/)
  if (hashes.length!==added.length || added.some((f,i)=>!hashes[i] || hashes[i]!==objects.get(f.path))) {
    throw new Error('新增文件与暂存版本不同，请先核对暂存内容')
  }
}

// Resolve the menu's group, path and search filter against Git's current status.
// Only the resulting literal file paths are ever passed to a Git write.
export async function selectedAction(root, state, data) {
  const preview = data.kind === 'previewPaths'
  const mode = preview ? data.mode : data.kind
  const {group, filter = '', folder, list} = data
  if (!pathActions.includes(mode) || typeof folder !== 'boolean') throw new Error('请选择文件或目录')
  if (group !== undefined && !pathGroups.includes(group)) throw new Error('更改分组无效')
  if (mode === 'trackPaths' && group !== 'untracked') throw new Error('请选择未跟踪的文件')
  if (mode === 'untrackPaths' && group !== 'tracked') throw new Error('请在更改分组中选择新增文件')
  if (typeof filter !== 'string' || filter.includes('\0')) throw new Error('筛选条件无效')
  const target = group && folder && data.path === '' ? '' : checkPath(data.path)
  const query = filter.trim().toLowerCase()
  if (mode === 'stashPaths' && !state.head) throw new Error('首次提交前还不能创建贮藏')
  // Re-read membership for both preview and execution. An omitted list preserves
  // the legacy all-tracked scope, whereas '' selects only unassigned changes.
  let inList = () => true
  if (list !== undefined) {
    if (group !== 'tracked' || typeof list !== 'string') throw new Error('更改列表参数无效')
    const {changelists} = await preferences(root)
    const chosen = changelists.find(item => item.name === list)
    if (list && !chosen) throw new Error('更改列表不存在，请刷新后重试')
    const members = new Set(chosen ? chosen.paths : changelists.flatMap(item => item.paths))
    inList = path => members.has(path) === Boolean(chosen)
  }
  const matches = name => !target || (folder ? name.startsWith(target + '/') : name === target)
  const selected = state.files.filter(f => {
    if (group && (f.x === '?') !== (group === 'untracked')) return false
    if (!inList(f.path)) return false
    if (!matches(f.path) || !f.path.toLowerCase().includes(query)) return false
    if (mode === 'addPaths') return f.y !== ' '
    if (mode === 'unstagePaths') return f.x !== ' ' && f.x !== '?'
    if (mode === 'untrackPaths') return (f.x === ' ' && f.y === 'A') || (f.x === 'A' && f.y === ' ')
    return true
  })
  if (!selected.length) {
    if (mode === 'addPaths') throw new Error('没有需要添加的文件')
    if (mode === 'unstagePaths') throw new Error('没有可取消暂存的文件')
    if (mode === 'untrackPaths') throw new Error('没有可撤销加入版本控制的新增文件，请核对暂存内容')
    throw new Error('所选范围没有更改，请刷新后重试')
  }
  const paths = new Set()
  for (const f of selected) {
    if (f.conflict) throw new Error('请先解决所选文件的冲突')
    paths.add(checkPath(f.path))
    if (f.oldPath && ((mode !== 'unstagePaths' && f.y === 'R') || (mode !== 'addPaths' && f.x === 'R'))) {
      if (folder && !matches(f.oldPath)) throw new Error('包含跨目录改名，请单独右键该文件处理')
      paths.add(checkPath(f.oldPath))
    }
  }
  if (list !== undefined && state.files.some(f => f.x !== '?' && !inList(f.path) &&
    (paths.has(f.path) || ((f.x === 'R' || f.y === 'R') && paths.has(f.oldPath))))) {
    throw new Error('改名涉及其他更改列表，请先核对所选文件')
  }
  // An index deletion and an untracked replacement can share a name. Git
  // cannot write the latter without also replacing the former in the index.
  if (group && mode !== 'unstagePaths' && state.files.some(f =>
    (f.x === '?') !== (group === 'untracked') && (paths.has(f.path) || paths.has(f.oldPath)))) {
    throw new Error('同一路径同时出现在两个分组，请先核对已暂存的删除或改名')
  }
  const names = [...paths]
  const stats = []
  const additions = mode === 'unstagePaths' && new Set(selected.filter(f=>f.x==='A').map(f=>f.path))
  for (const path of names) {
    if (!await checkWorkFile(root, path)) {
      if (mode === 'trackPaths' || mode === 'untrackPaths') throw new Error('新增文件已不存在，请刷新后重试')
      if (additions && additions.has(path)) throw new Error('新增文件已从磁盘删除，请先核对暂存内容')
      stats.push(null)
      continue
    }
    const info = await lstat(join(root,path))
    stats.push([info.size,info.mtimeMs,info.ctimeMs,info.mode])
  }
  const index = await git(root, ['diff','--cached','--raw','--no-renames','--no-abbrev','-z','--',...(target?[target]:[])])
  if (mode === 'untrackPaths') await verifyAdditions(root,selected,index)
  const stamp = createHash('sha256').update(JSON.stringify([
    root,state.branch,state.head,mode,target,folder,group,list,query,selected,stats,index
  ])).digest('hex')
  if (preview) return {stamp, files:selected.map(f=>f.oldPath && paths.has(f.oldPath)?f.oldPath+' → '+f.path:f.path)}
  if (stamp !== data.stamp) throw new Error('所选范围的改动已变化，请重新确认')
  if (indexCommands[mode]) {
    await git(root,[...indexCommands[mode],'--pathspec-from-file=-','--pathspec-file-nul'],{input:names.join('\0')+'\0'})
    return {}
  }
  if (typeof data.message !== 'string' || !data.message.trim() || data.message.length > 20000 || data.message.includes('\0')) {
    throw new Error(mode === 'commitPaths'?'请填写提交说明':'请填写贮藏说明')
  }
  const options = {head:state.head, paths:names, message:data.message}
  return mode === 'commitPaths' ? commitPaths(root,options) : stashPaths(root,options)
}
