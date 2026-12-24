import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const original=process.env
const parent=realpathSync.native(tmpdir())
const tmp=mkdtempSync(join(parent,'openidea-changelists-'))
assert.equal(dirname(tmp),parent)
after(()=>{
  process.env=original
  rmSync(tmp,{recursive:true,force:true,maxRetries:3})
})
process.env={
  ...Object.fromEntries(Object.entries(original).filter(([key])=>!/^GIT_/i.test(key))),
  CODEX_HOME:join(tmp,'用户设置'),
  GIT_CONFIG_GLOBAL:join(tmp,'empty'),GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',
  GIT_AUTHOR_NAME:'测试',GIT_COMMITTER_NAME:'测试',
  GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_EMAIL:'test@example.invalid'
}
const {git}=await import('../plugins/openidea-git/lib/git.mjs')
const {status}=await import('../plugins/openidea-git/lib/read.mjs')
const {changeList,preferences,setPreference}=await import('../plugins/openidea-git/lib/preferences.mjs')
const {selectedAction}=await import('../plugins/openidea-git/lib/selection.mjs')

const a='src/甲 [1].js', b='src/甲 1.js', c='乙.js', extra='未跟踪.js'
async function fixture(){
  const root=mkdtempSync(join(tmp,'仓库-'))
  const run=(...args)=>git(root,args)
  const put=(path,text)=>writeFileSync(join(root,path),text)
  await run('init','-q','-b','main')
  mkdirSync(join(root,'src'))
  for(const path of [a,b,c])put(path,'原始')
  await run('add','-A')
  await run('commit','-qm','初始化更改列表测试')
  put(a,'甲的工作版本')
  put(b,'仍在暂存区')
  await run('add','--',b)
  put(b,'乙的工作版本')
  put(c,'默认列表修改')
  put(extra,'新文件')
  const state=await status(root)
  const change=(target,name,options)=>changeList(root,state,{target,name,...options})
  const move=(name,...paths)=>change('move',name,{paths})
  const select=(kind,options)=>selectedAction(root,state,{kind,group:'tracked',folder:true,path:'',...options})
  const preview=(list,options)=>select('previewPaths',{mode:'commitPaths',list,...options})
  return {root,run,change,move,select,preview,state}
}

test('列表按仓库保存，移动和重命名保留收藏、书签与活动列表，删除仅解除分组',async()=>{
  const {root,run,change,move,preview,state}=await fixture()
  const snapshot=await run('status','--porcelain=v2','-z')
  const ref='refs/heads/main'
  await setPreference(root,{target:'favorites',ref,enabled:true})
  await change('create','  功能  ')
  await change('create','修复')
  await move('功能',a,b,a)
  await change('active','功能')
  await move('修复',b)
  await change('rename','功能',{message:'新功能'})
  await setPreference(root,{target:'bookmarks',ref:state.head,enabled:true})
  assert.deepEqual(await preferences(root),{
    favorites:[ref],bookmarks:[state.head],unstarred:[],activeList:'新功能',
    changelists:[{name:'新功能',paths:[a]},{name:'修复',paths:[b]}]
  })
  assert.deepEqual((await preferences(mkdtempSync(join(tmp,'其他-')))).changelists,[])
  assert.deepEqual((await preview('')).files,[c])
  await move('',b)
  assert.deepEqual((await preview('')).files.sort(),[b,c].sort())
  const prefs=await change('delete','新功能')
  assert.equal(prefs.activeList,'')
  assert.deepEqual(prefs.changelists,[{name:'修复',paths:[]}])
  assert.deepEqual((await preview('')).files.sort(),[a,b,c].sort())
  assert.equal(await run('status','--porcelain=v2','-z'),snapshot)
})

test('提交只包含当前列表内的字面路径，保留另一列表同目录的部分暂存文件',async()=>{
  const {root,run,change,move,preview,select}=await fixture()
  await change('create','提交')
  await change('create','保留')
  await move('提交',a)
  await move('保留',b)
  assert.deepEqual((await preview(undefined)).files.sort(),[a,b,c].sort())
  assert.deepEqual((await preview('保留',{mode:'stashPaths'})).files,[b])
  assert.deepEqual((await preview('提交',{mode:'addPaths'})).files,[a])
  await assert.rejects(preview('提交',{mode:'unstagePaths'}),/没有可取消/)
  await assert.rejects(preview('提交',{folder:false,path:b}),/没有更改/)
  const options={path:'src',filter:'.JS',list:'提交'}
  const {stamp,files}=await preview('提交',options)
  assert.deepEqual(files,[a])
  await select('commitPaths',{...options,stamp,message:'仅提交甲文件'})
  assert.equal(await run('show','HEAD:'+a),'甲的工作版本')
  assert.equal(await run('show','HEAD:'+b),'原始')
  assert.equal(await run('show','HEAD:'+c),'原始')
  assert.equal(await run('show',':'+b),'仍在暂存区')
  const current=await status(root)
  assert.deepEqual(current.files.map(f=>f.path).sort(),[b,c,extra].sort())
  assert.equal(current.files.find(f=>f.path===b).y,'M')
})

test('文件移动或列表更名后拒绝复用确认凭据，禁止非法路径、无效列表和未跟踪文件混入',async()=>{
  const {root,run,change,move,preview,select}=await fixture()
  const before=await run('status','--porcelain=v2','-z')
  await change('create','甲')
  await move('甲',a,b)
  const {stamp}=await preview('甲')
  const commit=list=>select('commitPaths',{list,stamp,message:'不应执行的提交'})
  await move('',a)
  await assert.rejects(commit('甲'),/已变化/)
  await move('甲',a)
  await change('rename','甲',{message:'乙'})
  await assert.rejects(commit('甲'),/不存在/)
  await assert.rejects(commit('乙'),/已变化/)
  for(const name of ['',null,'   ','换\n行','超'.repeat(101),' 乙 ']){
    await assert.rejects(change('create',name),/名称/)
  }
  await assert.rejects(change('delete',''),/不存在/)
  await assert.rejects(change('active','不存在'),/不存在/)
  await assert.rejects(move('乙','../上级'),/路径/)
  await assert.rejects(move('',a,extra),/已跟踪/)
  await assert.rejects(move('乙','不存在'),/已跟踪/)
  await assert.rejects(move('失效',a),/不存在/)
  await assert.rejects(preview(null),/参数/)
  await assert.rejects(preview('',{group:'untracked'}),/参数/)
  assert.deepEqual((await preferences(root)).changelists,[{name:'乙',paths:[b,a]}])
  assert.equal(await run('status','--porcelain=v2','-z'),before)
})

