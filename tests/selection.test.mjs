import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The Git wrapper takes a snapshot of the environment on import.
const original = process.env
const tmp = mkdtempSync(join(tmpdir(),'openidea-selection-'))
after(()=>rmSync(tmp,{recursive:true,force:true,maxRetries:3}))
process.env = {
  ...Object.fromEntries(Object.entries(original).filter(([key])=>!/^GIT_/i.test(key))),
  GIT_CONFIG_GLOBAL:join(tmp,'empty.gitconfig'), GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file',
  GIT_AUTHOR_NAME:'测试', GIT_AUTHOR_EMAIL:'test@example.invalid',
  GIT_COMMITTER_NAME:'测试', GIT_COMMITTER_EMAIL:'test@example.invalid'
}
const { git } = await import('../plugins/openidea-git/lib/git.mjs')
const { action } = await import('../plugins/openidea-git/lib/actions.mjs')
process.env = original

async function fixture(unborn=false) {
  const root=mkdtempSync(join(tmp,'repo-'))
  const run=(...args)=>git(root,args)
  const put=(path,value)=>writeFileSync(join(root,path),value)
  const read=path=>readFileSync(join(root,path),'utf8')
  await run('init','-q','-b','main')
  mkdirSync(join(root,'src'))
  if (!unborn) {
    put('src/a.js','原版')
    put('src/b.js','原版')
    await run('add','--all')
    await run('commit','-qm','准备分组选取测试')
  }
  const head=unborn?'':(await run('rev-parse','HEAD')).trim()
  const call=(kind,options)=>action(root,{kind,head,branch:'main',path:'',folder:true,...options})
  const preview=(mode,options)=>call('previewPaths',{mode,...options})
  const execute=async (mode,options)=>{
    const {files,stamp}=await preview(mode,options)
    await call(mode,{...options,stamp})
    return files
  }
  return {root,run,put,read,call,preview,execute}
}

test('未跟踪组按筛选结果直接暂存，不碰同一目录的部分暂存与未暂存修改',async()=>{
  const {run,put,read,preview,execute}=await fixture()
  put('src/a.js','暂存版')
  await run('add','--','src/a.js')
  put('src/a.js','工作版')
  put('src/b.js','待暂存')
  put('src/新.JS','加入')
  put('src/新.TS','保留')
  const untracked={group:'untracked',filter:' .js '}
  const tracked={group:'tracked',path:'src'}
  assert.deepEqual((await preview('commitPaths',tracked)).files,['src/a.js','src/b.js'])
  assert.deepEqual((await preview('stashPaths',untracked)).files,['src/新.JS'])
  assert.deepEqual(await execute('addPaths',untracked),['src/新.JS'])
  assert.equal(await run('show',':src/a.js'),'暂存版')
  assert.equal(await run('show',':src/新.JS'),'加入')
  assert.equal(await run('ls-files','--others','-z'),'src/新.TS\0')
  assert.deepEqual(await execute('unstagePaths',{...tracked,filter:'a.js'}),['src/a.js'])
  assert.equal(await run('show',':src/a.js'),'原版')
  assert.equal(read('src/a.js'),'工作版')
  assert.equal(read('src/新.TS'),'保留')
  assert.deepEqual(await execute('addPaths',tracked),['src/a.js','src/b.js'])
  assert.equal(await run('ls-files','--others','-z'),'src/新.TS\0')
  assert.equal(await run('show',':src/a.js'),'工作版')
})

test('分组、路径、索引或筛选条件改变后拒绝沿用旧的确认凭据',async()=>{
  const {run,put,read,preview,call}=await fixture()
  put('src/a.js','已修改')
  put('src/new.js','未跟踪')
  const selection={group:'tracked'}
  const {stamp}=await preview('addPaths',selection)
  for (const overrides of [{group:'untracked'},{filter:'a.js'},{path:'src'},{path:'src/a.js',folder:false}]){
    await assert.rejects(call('addPaths',{...selection,stamp,...overrides}),/已变化/)
  }
  await assert.rejects(preview('addPaths',{...selection,path:'../src'}),/路径无效/)
  await assert.rejects(preview('addPaths',{...selection,path:'src/new.js',folder:false}),/没有需要/)
  await assert.rejects(preview('unstagePaths',{group:'untracked'}),/没有可取消/)
  assert.equal(await run('diff','--cached','--name-only'),'')
  await run('add','--','src/a.js')
  const pending=await preview('unstagePaths',selection)
  put('src/a.js','新的暂存版')
  await run('add','--','src/a.js')
  await assert.rejects(call('unstagePaths',{...selection,stamp:pending.stamp}),/已变化/)
  assert.equal(await run('show',':src/a.js'),'新的暂存版')
  assert.equal(read('src/new.js'),'未跟踪')
})

test('已暂存改名可取消暂存，文件仍保留新名字',async()=>{
  const {run,read,execute}=await fixture()
  await run('mv','--','src/a.js','src/新.js')
  assert.deepEqual(await execute('unstagePaths',{group:'tracked'}),['src/a.js → src/新.js'])
  assert.equal(await run('diff','--cached','--name-only'),'')
  assert.equal(read('src/新.js'),'原版')
  assert.equal(await run('show',':src/a.js'),'原版')
})

test('未跟踪文件可按目录和筛选词加入再撤销版本控制，不自动暂存，已有修改保持原状',async()=>{
  const {run,put,read,preview,execute}=await fixture()
  put('src/a.js','已暂存修改')
  await run('add','--','src/a.js')
  put('src/b.js','未暂存修改')
  put('src/新 [1].JS','新增')
  put('src/新 1.TS','未选中')
  put('新 [1].JS','目录外')
  const target={group:'untracked',path:'src',filter:' .js '}
  const tracked={group:'tracked',path:'src'}
  assert.deepEqual(await execute('trackPaths',target),['src/新 [1].JS'])
  assert.equal(await run('status','--porcelain','-z','--','src/新 [1].JS'),' A src/新 [1].JS\0')
  assert.equal(await run('diff','--cached','--name-only','-z'),'src/a.js\0')
  assert.equal(await run('ls-files','--others','-z'),'src/新 1.TS\0新 [1].JS\0')
  assert.deepEqual(await execute('untrackPaths',tracked),['src/新 [1].JS'])
  assert.equal(await run('status','--porcelain','-z','--','src/新 [1].JS'),'?? src/新 [1].JS\0')
  assert.equal(read('src/新 [1].JS'),'新增')
  assert.equal(await run('show',':src/a.js'),'已暂存修改')
  assert.equal(read('src/b.js'),'未暂存修改')
  await assert.rejects(preview('trackPaths',{group:'tracked'}),/未跟踪/)
  await assert.rejects(preview('untrackPaths',{group:'untracked'}),/更改分组/)
  await assert.rejects(preview('trackPaths',{path:'src'}),/未跟踪/)
  await assert.rejects(preview('untrackPaths',{path:'src'}),/更改分组/)
})

test('首次提交前可加入空文件、暂存、仅取消暂存并保留加入状态，再回到未跟踪组',async()=>{
  const {run,put,read,execute}=await fixture(true)
  const names=['src/empty.txt','src/new.txt']
  const tracked={group:'tracked'}
  put(names[0],'')
  put(names[1],'新增')
  assert.deepEqual(await execute('trackPaths',{group:'untracked'}),names)
  assert.equal(await run('status','--porcelain','-z'),' A src/empty.txt\0 A src/new.txt\0')
  assert.deepEqual(await execute('addPaths',tracked),names)
  assert.equal(await run('status','--porcelain','-z'),'A  src/empty.txt\0A  src/new.txt\0')
  assert.deepEqual(await execute('unstagePaths',tracked),names)
  assert.equal(await run('diff','--cached','--name-only'),'')
  assert.equal(await run('status','--porcelain','-z'),' A src/empty.txt\0 A src/new.txt\0')
  assert.deepEqual(await execute('untrackPaths',tracked),names)
  assert.equal(await run('ls-files','--others','-z'),'src/empty.txt\0src/new.txt\0')
  assert.equal(read(names[0]),'')
  assert.equal(read(names[1]),'新增')
})

test('撤销版本控制只处理新文件，排除已修改或已删除的暂存新增，拒绝过期确认',async()=>{
  const {root,run,put,read,preview,call,execute}=await fixture()
  const tracked={group:'tracked'}
  for (const path of ['src/first','src/second','src/third'])put(path,'新增')
  await run('add','--','src')
  const {stamp}=await preview('untrackPaths',tracked)
  put('src/second','改变后的内容')
  unlinkSync(join(root,'src/third'))
  await assert.rejects(call('untrackPaths',{...tracked,stamp}),/已变化/)
  await assert.rejects(preview('unstagePaths',tracked),/核对暂存内容/)
  assert.deepEqual(await execute('untrackPaths',tracked),['src/first'])
  assert.equal(await run('ls-files','--others','-z'),'src/first\0')
  assert.equal(await run('show',':src/second'),'新增')
  assert.equal(await run('show',':src/third'),'新增')
  assert.equal(read('src/second'),'改变后的内容')
})

test('Git 忽略工作区变化时也会核对新增文件内容，保护唯一的暂存版本',async()=>{
  const {root,run,put,preview,call,read}=await fixture()
  const tracked={group:'tracked',path:'src/新增 [1]',folder:false}
  put(tracked.path,'暂存版')
  await run('add','--',tracked.path)
  await run('update-index','--assume-unchanged','--',tracked.path)
  const {stamp}=await preview('untrackPaths',tracked)
  put(tracked.path,'工作版')
  assert.equal(await run('status','--porcelain','-z'),'A  '+tracked.path+'\0')
  await assert.rejects(call('untrackPaths',{...tracked,stamp}),/与暂存版本不同/)
  assert.equal(await run('show',':'+tracked.path),'暂存版')
  assert.equal(read(tracked.path),'工作版')
  unlinkSync(join(root,tracked.path))
  await assert.rejects(preview('untrackPaths',tracked),/已不存在/)
  await assert.rejects(preview('unstagePaths',tracked),/核对暂存内容/)
  await assert.rejects(call('unstage',{paths:[tracked.path]}),/核对暂存内容/)
  assert.equal(await run('show',':'+tracked.path),'暂存版')
})
