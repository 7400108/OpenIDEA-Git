import { resolve, relative, isAbsolute, sep } from 'node:path'
import { realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { projectReader } from './lib/projects.mjs'
import { git } from './lib/git.mjs'

// Route only to an existing Codex project. The URI never grants filesystem access.
export async function projectLink(cwd, projects=projectReader()) {
  const repo=await realpath((await git(cwd,['rev-parse','--show-toplevel'])).replace(/\r?\n$/, ''))
  const here=await realpath(cwd)
  const list=await projects()
  const inside=(base,path)=>{
    const rel=relative(base,path)
    return !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep)
  }
  const matches=[]
  for (const project of list.projects) {
    // Git for Windows expands 8.3 names in --show-toplevel.
    if(!inside(project.path,cwd) && !inside(project.path,here))continue
    const path=await realpath(project.path).catch(()=>null)
    if(path && inside(repo,path) && inside(path,here))matches.push(project)
  }
  if(!matches.length) throw new Error('此目录没有对应的 Codex 本地项目，请先在 Codex 中打开它。')
  const target=matches.sort((a,b)=>b.path.length-a.path.length)[0]
  return 'codex://plugins/openidea-git@openidea-local/app/git_panel?path='+encodeURIComponent('/project/'+target.key)
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  projectLink(process.cwd()).then(url=>console.log(url)).catch(e=>{
    console.error(e.message)
    process.exitCode=1
  })
}
