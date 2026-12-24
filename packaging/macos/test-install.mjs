// node packaging/macos/test-install.mjs <解压后的 macOS 安装包目录>
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {accessSync,constants,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,statSync,unlinkSync,writeFileSync} from 'node:fs'
import {rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {delimiter,dirname,isAbsolute,join,resolve} from 'node:path'

function executable(name,path=process.env.PATH){
  const file=process.platform==='win32'&&!name.endsWith('.exe')?name+'.exe':name
  const dirs=path.split(delimiter).map(d=>d.replace(/^"|"$/g,'')).filter(isAbsolute)
  for(const candidate of isAbsolute(file)?[file]:dirs.map(d=>join(d,file))){
    if(!statSync(candidate,{throwIfNoEntry:false})?.isFile())continue
    try{accessSync(candidate,constants.X_OK);return candidate}catch{}
  }
  throw new Error('找不到可执行文件 '+name)
}

assert.ok(process.argv[2],'请指定解压后的 macOS 安装包目录')
const installer=realpathSync(resolve(process.argv[2],'.installer','install.mjs'))
const version=JSON.parse(readFileSync(join(dirname(installer),'payload/plugins/openidea-git/plugin.json'),'utf8')).version
const cli=executable(process.env.CODEX_CLI||'codex'),git=executable('git')
const tmp=realpathSync.native(mkdtempSync(join(tmpdir(),'Mac 试装 ')))
const home=join(tmp,'新用户'),profile=join(home,'.codex'),repo=join(tmp,'示例 项目')
const target=join(profile,'local-marketplaces','openidea-git')
const config=join(profile,'config.toml'),state=join(profile,'.codex-global-state.json')
const selection=JSON.stringify({'selected-project':{type:'local',projectId:'test'},'local-projects':{test:{rootPaths:[repo]}}})
const env={
  HOME:home,USERPROFILE:home,CODEX_HOME:profile,PATH:process.env.PATH,
  SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TMP:tmp,TEMP:tmp,TMPDIR:tmp,
  GIT_CONFIG_GLOBAL:join(tmp,'empty.gitconfig'),GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file'
}
const run=(file,args,options={})=>execFileSync(file,args,{
  cwd:tmp,env,encoding:'utf8',stdio:'pipe',windowsHide:true,timeout:90000,maxBuffer:8*1024*1024,...options
})
const codex=(...args)=>JSON.parse(run(cli,[...args,'--json']))
const server=()=>codex('mcp','list').find(s=>s.name==='openidea_git')
const uninstall=()=>run(process.execPath,[installer,'uninstall',cli])
function checkSettings(){
  assert.match(readFileSync(config,'utf8'),/model_reasoning_effort\s*=\s*"high"/)
  assert.equal(readFileSync(state,'utf8'),selection)
}

function checkPanel(){
  const plugin=codex('plugin','list','--marketplace','openidea-local').installed.find(p=>p.pluginId==='openidea-git@openidea-local')
  assert.ok(plugin?.enabled&&plugin.version===version)
  const service=server()
  assert.ok(service?.enabled)
  const transport=service.transport
  const cwd=realpathSync.native(transport.cwd)
  assert.equal(cwd,realpathSync.native(join(profile,'plugins','cache','openidea-local','openidea-git',version)))
  assert.deepEqual(transport.args.map(p=>realpathSync.native(p)),[join(cwd,'server.mjs')])
  const path=transport.env.PATH
  assert.ok(path,'MCP 未登记运行时路径')
  executable('git',path)
  const uri='ui://openidea-git/panel-v15.html'
  const input=[
    {id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'installer-test',version:'1'}}},
    {method:'notifications/initialized'},
    {id:2,method:'tools/list'},
    {id:3,method:'resources/read',params:{uri}},
    {id:4,method:'tools/call',params:{name:'git_read',arguments:{op:'projects'}}},
    {id:5,method:'tools/call',params:{name:'git_read',arguments:{op:'status',workspace:repo}}}
  ].map(r=>JSON.stringify({jsonrpc:'2.0',...r})+'\n').join('')
  const replies=run(executable(transport.command,path),transport.args,{cwd,input,env:{...env,PATH:path}})
  const results={}
  for(const line of replies.trim().split(/\r?\n/)){
    const {id,error,result}=JSON.parse(line)
    assert.ok(!error&&!result.isError,'面板请求失败 '+id)
    results[id]=result
  }
  assert.equal(results[1].serverInfo.version,version)
  const panel=results[2].tools.find(t=>t.name==='git_panel')._meta
  assert.equal(panel['openai/ui'].entrypoints[0].type,'global')
  assert.equal(panel.ui.resourceUri,uri)
  assert.equal(results[3].contents[0].uri,uri)
  assert.match(results[3].contents[0].text,/选择文件以预览其更改/)
  assert.equal(results[4].structuredContent.selected,repo)
  const status=results[5].structuredContent
  assert.equal(status.workspace,repo)
  assert.equal(status.branch,'main')
  assert.deepEqual(status.files.map(f=>f.path),['中文 新文件.txt'])
}

try{
  mkdirSync(profile,{recursive:true})
  mkdirSync(repo)
  run(git,['-C',repo,'init','-q','-b','main'])
  writeFileSync(join(repo,'中文 新文件.txt'),'临时工作内容')
  writeFileSync(config,'model_reasoning_effort = "high"\n')
  writeFileSync(state,selection)
  assert.equal(server(),undefined)
  for(const step of ['首次安装','覆盖安装']){
    const specified=step==='首次安装'||process.env.CODEX_CLI
    run(process.execPath,[installer,'install',...(specified?[cli,git]:[])])
    checkSettings()
    checkPanel()
    console.log(step+'、中文侧栏和项目状态通过')
  }
  const extra=join(target,'用户文件.txt')
  writeFileSync(extra,'保留',{flag:'wx'})
  assert.throws(uninstall,error=>error.status>0)
  assert.equal(readFileSync(extra,'utf8'),'保留')
  checkSettings()
  checkPanel()
  unlinkSync(extra)
  uninstall()
  assert.ok(!existsSync(target),'卸载后仍有插件源')
  checkSettings()
  assert.equal(server(),undefined)
  assert.ok(!existsSync(target),'mcp list 新建了插件源目录')
  assert.ok(!codex('plugin','marketplace','list').marketplaces.some(m=>m.name==='openidea-local'))
  assert.ok(!existsSync(target))
  assert.doesNotMatch(readFileSync(config,'utf8'),/openidea-git@openidea-local/)
  codex('plugin','marketplace','add',join(dirname(installer),'payload'))
  assert.throws(()=>run(process.execPath,[installer,'install',cli,git]),error=>error.status>0)
  assert.throws(uninstall,error=>error.status>0)
  const existing=codex('plugin','marketplace','list').marketplaces.find(m=>m.name==='openidea-local')
  assert.equal(realpathSync.native(existing.root),realpathSync.native(join(dirname(installer),'payload')))
  codex('plugin','marketplace','remove','openidea-local')
  checkSettings()
  console.log('未知文件保护、卸载和无关设置保留检查通过')
}finally{
  assert.equal(dirname(tmp),realpathSync.native(tmpdir()))
  assert.equal(realpathSync.native(tmp),tmp)
  await rm(tmp,{recursive:true,force:true,maxRetries:3})
  assert.ok(!existsSync(tmp))
}
