import {createHash,randomUUID} from 'node:crypto'
import {readFile,writeFile,rename,mkdir,unlink} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {homedir} from 'node:os'
import {checkPath} from './git.mjs'

function location(root){
  const id=createHash('sha256').update(root).digest('hex')
  return join(process.env.CODEX_HOME||join(homedir(),'.codex'),'openidea-git','preferences',id+'.json')
}

function validListName(name){
  return typeof name==='string' && name.trim() && name.length<=100 && !/[\x00-\x1f\x7f]/.test(name)
}

export async function preferences(root){
  const result={favorites:[],unstarred:[],bookmarks:[],changelists:[],activeList:''}
  try{
    const data=JSON.parse(await readFile(location(root),'utf8'))
    for(const key of ['favorites','unstarred','bookmarks']){
      if(Array.isArray(data?.[key]))result[key]=data[key].filter(v=>typeof v==='string')
    }
    const names=new Set(), assigned=new Set()
    for(const item of Array.isArray(data?.changelists)?data.changelists:[]){
      if(!validListName(item?.name)||!Array.isArray(item.paths))continue
      const name=item.name.trim()
      if(names.has(name))continue
      names.add(name)
      const paths=[]
      for(const path of item.paths){
        if(assigned.has(path))continue
        try{ checkPath(path) }catch{ continue }
        assigned.add(path)
        paths.push(path)
      }
      result.changelists.push({name,paths})
    }
    if(names.has(data?.activeList))result.activeList=data.activeList
  }catch{/* A missing or damaged preference file must never stop the panel from opening. */}
  return result
}

export async function setPreference(root,{target,ref,enabled}){
  if(typeof enabled!=='boolean'||typeof ref!=='string'||!(target==='favorites'?/^refs\/(heads|remotes)\/[^\s\x00-\x1f]+$/.test(ref)
    :target==='bookmarks'&&/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref)))throw new Error('无效的收藏或书签')
  const prefs=await preferences(root)
  for(const key of target==='favorites'?['favorites','unstarred']:['bookmarks']){
    const values=new Set(prefs[key])
    if(enabled===(key===target))values.add(ref)
    else values.delete(ref)
    prefs[key]=[...values]
  }
  return save(root,prefs)
}

export async function changeList(root,state,{target,name,message,paths}){
  const prefs=await preferences(root)
  const lists=prefs.changelists
  if(name!==''&&!validListName(name))throw new Error('更改列表名称无效')
  name=name.trim()
  const list=lists.find(item=>item.name===name)
  if(target!=='create'&&!list&&(name!==''||!['move','active'].includes(target))){
    throw new Error('更改列表不存在，请刷新后重试')
  }
  if(target==='create'||target==='rename'){
    const value=target==='create'?name:message
    if(!validListName(value))throw new Error('请输入有效的更改列表名称（最多 100 个字符）')
    const next=value.trim()
    if(lists.some(item=>item.name===next&&(target==='create'||item!==list)))throw new Error('更改列表名称已存在')
    if(target==='create')lists.push({name:next,paths:[]})
    else{
      list.name=next
      if(prefs.activeList===name)prefs.activeList=next
    }
  }else if(target==='delete'){
    prefs.changelists=lists.filter(item=>item!==list)
    if(prefs.activeList===name)prefs.activeList=''
  }else if(target==='active'){
    prefs.activeList=name
  }else if(target==='move'){
    if(!Array.isArray(paths)||!paths.length)throw new Error('请选择要移动的更改')
    const tracked=new Set(state.files.filter(f=>f.x!=='?').map(f=>f.path))
    const moved=new Set(paths.map(checkPath))
    for(const path of moved)if(!tracked.has(path))throw new Error('仅可移动当前已跟踪的更改，请刷新后重试')
    for(const item of lists)item.paths=item.paths.filter(path=>!moved.has(path))
    if(list)list.paths=list.paths.concat([...moved])
  }else throw new Error('无效的更改列表操作')
  return save(root,prefs)
}

async function save(root,prefs){
  const file=location(root), temp=file+'.'+randomUUID()
  await mkdir(dirname(file),{recursive:true})
  await writeFile(temp,JSON.stringify(prefs),{flag:'wx',mode:0o600})
  try{await rename(temp,file)}finally{await unlink(temp).catch(()=>{})}
  return prefs
}
