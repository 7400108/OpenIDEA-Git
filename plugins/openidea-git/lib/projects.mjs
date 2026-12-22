import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

// Codex Desktop has no stable "active project changed" API. Only use the
// selected local project and saved project roots, never the most recent chat.
export function catalog(state, roots = []) {
  const projects = new Map()
  const normalize = value => typeof value === 'string' && isAbsolute(value) &&
    !value.includes('\0') && !(process.platform === 'win32' && /^(\\\\|\/\/)/.test(value)) ?
    resolve(value) : ''
  function add(value, label) {
    const path = normalize(value)
    if (path && !projects.has(path)) {
      const key=createHash('sha256').update(path).digest('hex').slice(0,24)
      projects.set(path, {path, key, name:label || basename(path) || path})
    }
    return path
  }
  const saved = state['local-projects'] || {}
  for (const project of Object.values(saved)) {
    if (!Array.isArray(project?.rootPaths)) continue
    for (const path of project.rootPaths) add(path, project.rootPaths.length===1 ? project.name : '')
  }
  const selections = Object.keys(state)
    .filter(key => key === 'selected-project' || key.startsWith('electron-owner-value:selected-project:'))
    .map(key => state[key]).filter(Boolean)
  let selected = ''
  if (selections.length===1 && selections[0].type==='local') {
    const primary=saved[selections[0].projectId]?.rootPaths?.[0]
    selected=normalize(primary)
  }
  if (!selections.length) {
    const old = state['electron-saved-workspace-roots']
    if (Array.isArray(old)) for (const path of old) add(path)
    const active=state['active-workspace-roots']
    if (Array.isArray(active)) selected=add(active[0])
  }
  const hostRoots=[]
  for (const root of roots) {
    if (typeof root?.uri!=='string' || !root.uri.startsWith('file:')) continue
    try {
      const path=add(fileURLToPath(root.uri),root.name)
      if(path)hostRoots.push(path)
    } catch { /* A remote URI may not name a local directory. */ }
  }
  if (!selected && hostRoots.length===1) selected=hostRoots[0]
  return {selected:projects.has(selected) ? selected : '', projects:[...projects.values()]}
}

function profileHome() {
  if (process.env.CODEX_HOME) return process.env.CODEX_HOME
  // Stdio children may not inherit CODEX_HOME. Stay with the installing profile.
  const cache = fileURLToPath(new URL('../../../../', import.meta.url))
  if (basename(cache)==='cache' && basename(dirname(cache))==='plugins') return dirname(dirname(cache))
  return join(homedir(), '.codex')
}

// Codex may give a thread tab only a thread id. Resolve its directory once,
// read-only, and match it against the same registered projects as the sidebar.
async function threadProject(home, id, list, roots) {
  const match = cwd => {
    if (typeof cwd!=='string') return
    if (process.platform==='win32') cwd=cwd.replace(/^\\\\\?\\(?=[A-Za-z]:\\)/,'')
    if (!isAbsolute(cwd)) return
    return list.projects.find(p=>relative(p.path,cwd)==='')?.key
  }
  if (typeof id==='string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) {
    let db
    try {
      const {DatabaseSync}=await import('node:sqlite')
      db=new DatabaseSync(join(home,'state_5.sqlite'), {readOnly:true,allowExtension:false})
      const row=db.prepare('SELECT cwd FROM threads WHERE id=?').get(id)
      if(row) return match(row.cwd)
    } catch { /* Optional desktop metadata can be missing or locked. */ }
    finally { db?.close() }
  }
  if (roots?.length===1) {
    try { return match(fileURLToPath(roots[0].uri)) } catch { /* No local root. */ }
  }
}

export function projectReader(home = profileHome()) {
  const file=join(home,'.codex-global-state.json')
  let stamp, cached, previousRoots
  return async (roots, openingThread) => {
    let next
    try { const meta=await stat(file); next=meta.mtimeMs+'-'+meta.size }
    catch(e) { if (e.code==='ENOENT') return catalog({},roots); throw e }
    if (stamp!==next || previousRoots!==roots) {
      const state=JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''))
      cached=catalog(state,roots)
      previousRoots=roots
      stamp=next
    }
    if (openingThread) {
      const initialKey=await threadProject(home,openingThread.id,cached,roots)
      if (initialKey) return {...cached,initialKey}
    }
    return cached
  }
}
