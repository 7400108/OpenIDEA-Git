// Called by the two Finder launchers. Only the local plugin source is managed here.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {cpSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmdirSync,writeFileSync} from 'node:fs'
import {rm} from 'node:fs/promises'
import {homedir} from 'node:os'
import {delimiter,dirname,isAbsolute,join} from 'node:path'

const [mode,cliPath,gitPath]=process.argv.slice(2)
const market='openidea-local', name='openidea-git', id=name+'@'+market
const payload=join(import.meta.dirname,'payload')
const marker='.openidea-git-install'
const home=process.env.CODEX_HOME||join(homedir(),'.codex')
const systemDirs=['/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin','/usr/sbin','/sbin']
const search=[...new Set([...(process.env.PATH||'').split(delimiter).filter(isAbsolute),...systemDirs])]
const onPath=command=>search.map(d=>join(d,process.platform==='win32'?command+'.exe':command))
const read=path=>JSON.parse(readFileSync(path,'utf8'))
const entry=path=>lstatSync(path,{throwIfNoEntry:false})
const same=(a,b)=>!!a&&!!b&&existsSync(a)&&existsSync(b)&&realpathSync(a)===realpathSync(b)
const options={cwd:home,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:8*1024*1024,stdio:'pipe'}

function locate(candidates,args,pattern,message){
  for(const file of candidates){
    if(!isAbsolute(file)||!existsSync(file))continue
    try{if(pattern.test(execFileSync(file,args,options)))return file}
    catch{ /* Try the next installed runtime. */ }
  }
  throw new Error(message)
}

// Refuse to replace a checkout, a link, or a previously installed copy with user edits.
function fingerprint(dir){
  const hash=createHash('sha256')
  for(const path of readdirSync(dir,{recursive:true}).sort()){
    if(path===marker)continue
    const full=join(dir,path),info=lstatSync(full)
    if(!info.isDirectory()&&!info.isFile())throw new Error('目录中有链接或特殊文件，已停止。'+full)
    hash.update(JSON.stringify([path,info.isDirectory()?null:info.size]))
    if(info.isFile())hash.update(readFileSync(full))
  }
  return id+'\n'+hash.digest('hex')
}
function checkSource(dir){
  const file=join(dir,marker)
  if(!entry(dir)?.isDirectory()||!entry(file)?.isFile()||readFileSync(file,'utf8')!==fingerprint(dir)){
    throw new Error('插件源目录包含其他文件或本地修改，已保留原内容。请先检查 '+dir)
  }
}

function prepare(dir){
  const git=locate(gitPath?[gitPath]:onPath('git'),['--version'],/^git version /,
    '未找到可用的 Git。请安装 Git 或 Apple 命令行开发工具后重试。')
  const root=join(dir,'plugins',name)
  cpSync(payload,dir,{recursive:true,filter:file=>{
    const info=lstatSync(file)
    if(!info.isFile()&&!info.isDirectory())throw new Error('安装包含有链接或特殊文件，请重新解压。')
    return !file.endsWith('.DS_Store')
  }})
  const manifest=read(join(root,'plugin.json'))
  const index=read(join(dir,'.agents/plugins/marketplace.json'))
  if(manifest.name!==name||index.name!==market||index.plugins.length!==1||
      index.plugins[0].name!==name||index.plugins[0].source.path!=='./plugins/'+name)
    throw new Error('插件清单不匹配，请重新解压安装包。')
  // The desktop app can have a much shorter PATH than Terminal.
  const path=[...new Set([dirname(process.execPath),dirname(git),...systemDirs])].join(delimiter)
  const file=join(root,'mcp.json'),mcp=read(file)
  mcp.mcpServers.openidea_git.env={PATH:path}
  writeFileSync(file,JSON.stringify(mcp,null,2)+'\n')
  writeFileSync(join(dir,marker),fingerprint(dir),{flag:'wx'})
  return manifest.version
}

async function removeDirectory(path){
  await rm(path,{recursive:true,maxRetries:3})
  if(entry(path))throw new Error('目录未能完全清理，请检查 '+path)
}

async function configure(parent){
  const target=join(parent,name)
  const cli=locate(cliPath?[cliPath]:[
    '/Applications/Codex.app/Contents/Resources/codex',
    join(homedir(),'Applications/Codex.app/Contents/Resources/codex'),
    ...onPath('codex')
  ],['plugin','marketplace','--help'],/plugin marketplace/,
    '未找到支持本地插件的 Codex 命令行。请更新 Codex，或安装支持 codex plugin 的 CLI。')
  function codex(...args){
    try{return JSON.parse(execFileSync(cli,[...args,'--json'],options))}
    catch(error){
      throw new Error('Codex 操作失败，命令为 codex '+args.slice(0,3).join(' ')+'\n'+
        (error.stderr?.trim().slice(0,600)||'请检查插件配置和 Codex 版本。'))
    }
  }
  const registered=()=>codex('plugin','marketplace','list').marketplaces.find(m=>m.name===market)
  const installed=()=>codex('plugin','list','--marketplace',market).installed.find(p=>p.pluginId===id)
  const existing=registered()
  const owned=!!entry(target)
  if(existing&&!same(existing.root,target))throw new Error('已有其他来源的 openidea-local，保留现有注册。请检查 '+existing.root)
  if(owned)checkSource(target)
  const previous=existing&&installed()
  if(mode==='uninstall'){
    if(previous)codex('plugin','remove',id)
    if(existing)codex('plugin','marketplace','remove',market)
    if(owned){
      checkSource(target)
      await removeDirectory(target)
    }
    console.log('已卸载 OpenIDEA Git。请重新打开 Codex。')
    return
  }
  function activate(version){
    const added=codex('plugin','add',id)
    const plugin=installed()
    if(added.pluginId!==id||!plugin?.enabled||plugin.version!==version)
      throw new Error('未检测到已启用的 OpenIDEA Git '+version+'。')
    const server=codex('mcp','list').find(s=>s.name==='openidea_git'&&s.enabled)?.transport
    if(server?.command!=='node'||!same(server.cwd,added.installedPath)||!server.env?.PATH||
        server.args?.length!==1||!same(server.args[0],join(added.installedPath,'server.mjs')))
      throw new Error('Git 面板入口未正确注册。请检查 Codex 中是否已有同名的 openidea_git 配置。')
  }

  const work=mkdtempSync(join(parent,'.openidea-git-'))
  const stage=join(work,'next'),backup=join(work,'previous')
  let moved=false
  try{
    console.log('正在检查运行环境并准备插件…')
    const version=prepare(stage)
    if(owned)renameSync(target,backup)
    renameSync(stage,target)
    moved=true
    console.log('正在登记插件并检查 Codex 侧栏入口…')
    if(!existing)codex('plugin','marketplace','add',target)
    activate(version)
    console.log('已安装 OpenIDEA Git '+version+'。请重新打开 Codex，选择项目并点击侧栏的 Git。')
  }catch(error){
    try{
      if(moved){
        if(!previous&&same(registered()?.root,target)){
          if(installed())codex('plugin','remove',id)
          if(!existing)codex('plugin','marketplace','remove',market)
        }
        renameSync(target,stage)
      }
      if(owned&&existsSync(backup))renameSync(backup,target)
      if(moved&&previous)activate(previous.version)
    }catch(restore){
      throw new Error(error.message+'\n自动还原未完成。请检查 '+work+'\n'+restore.message)
    }
    await removeDirectory(work)
    throw error
  }
  await removeDirectory(work)
}

try{
  if(!['install','uninstall'].includes(mode)||!isAbsolute(home))throw new Error('安装参数或 CODEX_HOME 路径无效。')
  const parent=join(home,'local-marketplaces')
  mkdirSync(parent,{recursive:true,mode:0o700})
  const lock=join(parent,'.openidea-git.lock')
  try{mkdirSync(lock)}catch(error){
    if(error.code==='EEXIST')throw new Error('另一个安装任务正在运行。若上次意外中断，请检查 '+lock)
    throw error
  }
  try{await configure(parent)}finally{rmdirSync(lock)}
}catch(error){
  console.error('OpenIDEA Git 操作失败。\n'+error.message)
  process.exitCode=1
}
