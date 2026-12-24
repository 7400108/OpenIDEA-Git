import {test, after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync, readFileSync, unlinkSync, mkdirSync, existsSync} from 'node:fs'
import {join, dirname, resolve} from 'node:path'
import {tmpdir} from 'node:os'

const tmp=mkdtempSync(join(resolve(tmpdir()),'openidea-files-'))
assert.equal(dirname(tmp),resolve(tmpdir()))
after(()=>rmSync(tmp,{recursive:true,force:true,maxRetries:3}))
const env=process.env
after(()=>{process.env=env})
process.env={
  ...Object.fromEntries(Object.entries(env).filter(([key])=>!/^GIT_/i.test(key))),
  GIT_CONFIG_GLOBAL:join(tmp,'empty'),GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',
  GIT_AUTHOR_NAME:'测试',GIT_AUTHOR_EMAIL:'test@example.invalid',
  GIT_COMMITTER_NAME:'测试',GIT_COMMITTER_EMAIL:'test@example.invalid'
}
const {git}=await import('../plugins/openidea-git/lib/git.mjs')
const {status}=await import('../plugins/openidea-git/lib/read.mjs')
const {fileAction}=await import('../plugins/openidea-git/lib/file-actions.mjs')
const {createFileActions}=await import('../plugins/openidea-git/public/file-actions.js')
const {changeRows}=await import('../plugins/openidea-git/public/trees.js')

async function fixture() {
  const root=mkdtempSync(join(tmp,'case-'))
  const run=(...args)=>git(root,args)
  const write=(name,text)=>writeFileSync(join(root,name),text)
  const read=name=>readFileSync(join(root,name),'utf8')
  await run('init','-q','-b','main')
  write('a.txt','旧版本\n')
  write('b.txt','初始内容\n')
  await run('add','a.txt','b.txt')
  await run('commit','-qm','初始化文件')
  const invoke=async (kind,data)=>fileAction(root,await status(root),{kind,...data})
  const preview=(target,paths,message)=>invoke('previewFile',{target,paths,message})
  const apply=async (target,paths,message)=>{
    const {stamp}=await preview(target,paths,message)
    return invoke('applyFile',{target,paths,message,stamp})
  }
  return {root,run,write,read,invoke,preview,apply}
}

test('回滚只操作所选路径，保留新文件和其他暂存内容，核对预览后的文件变化',async()=>{
  const {root,run,write,read,invoke,preview,apply}=await fixture()
  write('a.txt','暂存内容\n')
  write('b.txt','另一份暂存\n')
  write('新建.txt','不应丢失')
  await run('add','a.txt','b.txt','新建.txt')
  write('a.txt','工作内容\n')
  await assert.rejects(preview('rollback',['a.txt','新建.txt']),/新增/)
  const {stamp}=await preview('rollback',['a.txt'])
  write('a.txt','更新内容\n')
  await assert.rejects(invoke('applyFile',{target:'rollback',paths:['a.txt'],stamp}),/变化/)
  assert.equal(read('a.txt'),'更新内容\n')
  await apply('rollbackWork',['a.txt'])
  assert.equal(read('a.txt'),'暂存内容\n')
  assert.equal(await run('show',':a.txt'),'暂存内容\n')
  await apply('rollback',['a.txt'])
  assert.equal(read('a.txt'),'旧版本\n')
  assert.equal(await run('show',':a.txt'),'旧版本\n')
  assert.equal(await run('show',':b.txt'),'另一份暂存\n')
  assert.equal(read('新建.txt'),'不应丢失')
  unlinkSync(join(root,'a.txt'))
  await apply('rollback',['a.txt'])
  assert.equal(read('a.txt'),'旧版本\n')
  await run('rm','-q','a.txt')
  write('a.txt','未跟踪替代内容')
  await assert.rejects(preview('rollback',['a.txt']),/变化|创建|未跟踪/)
  assert.equal(read('a.txt'),'未跟踪替代内容')
})

test('忽略规则锚定所选文件并转义括号、空格和井号，不改变其他文件归属',async()=>{
  const {root,write,read,preview,apply}=await fixture()
  mkdirSync(join(root,'记录'))
  const name='记录/!#草稿 [1].txt', other='记录/!#草稿 1.txt'
  write(name,'文件一')
  write(other,'文件二')
  write('.gitignore','# 已有规则')
  await apply('ignore',[name])
  assert.ok(read('.gitignore').startsWith('# 已有规则\n/'))
  assert.equal((await status(root)).files.some(f=>f.path===name),false)
  assert.equal((await status(root)).files.some(f=>f.path===other),true)
  await apply('exclude',[other])
  assert.equal((await status(root)).files.some(f=>f.path===other),false)
  assert.equal(read(name),'文件一')
  await assert.rejects(preview('ignore',['.gitignore']),/自身/)
  write('a.txt','修改')
  await assert.rejects(preview('ignore',['a.txt']),/未跟踪/)
})

test('接受我的或对方的冲突版本并暂存，不涉及其他路径',async()=>{
  const {root,run,write,read,apply,preview}=await fixture()
  await run('switch','-c','另一个分支')
  write('a.txt','对方内容\n')
  write('b.txt','对方修改\n')
  await run('commit','-qam','修改两个文件')
  await run('switch','main')
  write('a.txt','我的内容\n')
  write('b.txt','本地修改\n')
  await run('commit','-qam','本地也修改两个文件')
  await assert.rejects(run('merge','-m','合并另一个分支','另一个分支'))
  await assert.rejects(preview('rollback',['a.txt']),/冲突/)
  await apply('ours',['a.txt'])
  assert.equal(read('a.txt'),'我的内容\n')
  assert.deepEqual((await status(root)).files.filter(f=>f.conflict).map(f=>f.path),['b.txt'])
  await apply('theirs',['b.txt'])
  assert.equal(read('b.txt'),'对方修改\n')
  assert.equal(await run('show',':b.txt'),'对方修改\n')
  assert.equal((await status(root)).files.some(f=>f.conflict),false)
})

test('冲突一侧已删除时必须先预览删除，文件新增修改后需重新确认',async()=>{
  const {root,run,write,preview,invoke,apply}=await fixture()
  await run('switch','-c','删除文件')
  await run('rm','a.txt')
  await run('commit','-qm','移除过期内容')
  await run('switch','main')
  write('a.txt','保留我的修改\n')
  await run('commit','-qam','本地调整原文件')
  await assert.rejects(run('merge','-m','合并删除文件分支','删除文件'))
  const paths=['a.txt']
  const {stamp,removal}=await preview('theirs',paths)
  assert.equal(removal,true)
  assert.equal((await preview('ours',paths)).removal,false)
  write('a.txt','用户刚刚手动解决的版本\n')
  await assert.rejects(invoke('applyFile',{target:'theirs',paths,stamp}),/变化/)
  assert.equal(existsSync(join(root,'a.txt')),true)
  await apply('theirs',paths)
  assert.equal(existsSync(join(root,'a.txt')),false)
  assert.equal((await run('diff','--cached','--name-status')).trim(),'D\ta.txt')
})

test('应用文本补丁只改动已预览的工作区文件，拒绝覆盖本地文件、越界与链接补丁',async()=>{
  const {root,run,write,read,preview,apply,invoke}=await fixture()
  write('a.txt','补丁版本\n')
  const patch=await run('diff','--','a.txt')
  await run('restore','a.txt')
  const {stamp,files}=await preview('patch',[],patch)
  assert.deepEqual(files,['a.txt'])
  await assert.rejects(invoke('applyFile',{target:'patch',paths:[],message:patch.replace('补丁版本','其他版本'),stamp}),/变化/)
  await apply('patch',[],patch)
  assert.equal(read('a.txt'),'补丁版本\n')
  assert.equal(await run('diff','--cached'),'')
  const add='diff --git a/新.txt b/新.txt\nnew file mode 100644\n--- /dev/null\n+++ b/新.txt\n@@ -0,0 +1 @@\n+新增文件\n'
  await assert.rejects(preview('patch',[],add.replaceAll('新.txt','../越界.txt')))
  await assert.rejects(preview('patch',[],add.replace('100644','120000')),/链接/)
  write('新.txt','不能替换')
  await assert.rejects(preview('patch',[],add),/未跟踪/)
  write('.gitignore','新.txt\n')
  await assert.rejects(preview('patch',[],add),/忽略/)
  assert.ok(!existsSync(join(root,'../越界.txt')))
  assert.equal(read('新.txt'),'不能替换')
  unlinkSync(join(root,'新.txt'))
  await apply('patch',[],add)
  assert.equal(read('新.txt'),'新增文件\n')
})

test('目录回滚菜单的范围只包含已跟踪更改，取消后不调用确认写入',async()=>{
  const files=changeRows([{path:'a.txt',x:' ',y:'M'},{path:'新增',x:'A',y:' '}])
  const calls=[]
  const actions=createFileActions({
    getState:()=>({head:'head',name:'本地',branch:'main'}),
    writeChange:async(kind,data)=>{calls.push({kind,data});return {files:data.paths}},
    modal:async()=>null,esc:value=>value
  })
  const html=actions.menu(files,key=>key)
  assert.match(html,/file-op-rollback/)
  assert.match(html,/file-op-copy-staged/)
  await actions.run('file-op-rollback',files)
  assert.deepEqual(calls,[{kind:'previewFile',data:{target:'rollback',paths:['a.txt']}}])
})
