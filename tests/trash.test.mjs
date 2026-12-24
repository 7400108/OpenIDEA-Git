import {test, after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync, mkdirSync, symlinkSync, linkSync, existsSync, renameSync} from 'node:fs'
import {join, dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'

const tmpRoot=realpathSync.native(tmpdir())
const tmp=mkdtempSync(join(tmpRoot,'openidea-trash-'))
assert.equal(dirname(tmp),tmpRoot)
after(()=>rmSync(tmp,{recursive:true,force:true,maxRetries:3}))
const env=process.env
after(()=>{process.env=env})
process.env={
  ...Object.fromEntries(Object.entries(env).filter(([key])=>!/^GIT_/i.test(key))),
  GIT_CONFIG_GLOBAL:join(tmp,'empty'), GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file',
  GIT_AUTHOR_NAME:'测试', GIT_AUTHOR_EMAIL:'test@example.invalid',
  GIT_COMMITTER_NAME:'测试', GIT_COMMITTER_EMAIL:'test@example.invalid'
}

const {git}=await import('../plugins/openidea-git/lib/git.mjs')
const {status}=await import('../plugins/openidea-git/lib/read.mjs')
const {action}=await import('../plugins/openidea-git/lib/actions.mjs')

async function fixture() {
  const root=mkdtempSync(join(tmp,'case-'))
  const run=(...args)=>git(root,args)
  const write=(name,content='保留')=>writeFileSync(join(root,name),content)
  const read=name=>readFileSync(join(root,name),'utf8')
  await run('init','-q','-b','main')
  mkdirSync(join(root,'目录'))
  write('目录/已跟踪')
  write('.gitignore','*.log\n')
  await run('add','--all')
  await run('commit','-qm','初始化回收测试')
  const {head,branch}=await status(root)
  const preview=paths=>action(root,{kind:'previewFile',target:'trash',paths,head,branch})
  const apply=(paths,stamp)=>action(root,{kind:'applyFile',target:'trash',paths,head,branch,stamp})
  return {root,read,write,run,preview,apply}
}

test('仅回收已确认的未跟踪文件，保留同目录其他文件、索引和 Git 历史', {
  skip:process.platform!=='win32'&&'需要 Windows 系统回收站'
},async()=>{
  const {root,read,write,run,preview,apply}=await fixture()
  const paths=['目录/空 格[1].txt',"目录/含'引号 $() & 中文.txt"]
  for(const name of paths)write(name,'临时回收验证')
  write('目录/已跟踪','暂存内容')
  await run('add','目录/已跟踪')
  write('目录/已跟踪','工作区内容')
  write('目录/隐藏.log')
  write('目录/其他')
  const head=await run('rev-parse','HEAD')
  const index=await run('write-tree')
  const {files,stamp}=await preview(paths)
  assert.deepEqual(files,paths)
  for(const name of paths)assert.equal(read(name),'临时回收验证')
  write('目录/预览后新增')
  assert.deepEqual(await apply(paths,stamp),{count:2})
  for(const name of paths)assert.equal(existsSync(join(root,name)),false)
  assert.equal(read('目录/已跟踪'),'工作区内容')
  for(const name of ['目录/隐藏.log','目录/其他','目录/预览后新增'])assert.equal(read(name),'保留')
  assert.equal(await run('rev-parse','HEAD'),head)
  assert.equal(await run('write-tree'),index)
  // Query only records from this unique temp directory. Never empty the bin.
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const count=execFileSync(shell,['-NoProfile','-NonInteractive','-Command',`
    $ErrorActionPreference='Stop'
    $bin=(New-Object -ComObject Shell.Application).Namespace(10)
    @($bin.Items() | Where-Object { $_.ExtendedProperty('System.Recycle.DeletedFrom') -eq $env:CHECK_TRASH_DIR }).Count
  `],{encoding:'utf8',env:{...process.env,CHECK_TRASH_DIR:join(root,'目录')},windowsHide:true})
  assert.equal(Number(count.trim()),2)
})

test('缺失确认、文件内容或身份变化、选择范围变化及加入版本控制后均拒绝回收整批',async()=>{
  const {root,read,write,run,preview,apply}=await fixture()
  const paths=['甲','乙']
  paths.forEach(p=>write(p))
  const {stamp}=await preview(paths)
  await assert.rejects(apply(paths),/变化/)
  await assert.rejects(apply(['乙'],stamp),/变化/)
  write('乙','已修改')
  await assert.rejects(apply(paths,stamp),/变化/)
  renameSync(join(root,'乙'),join(root,'原乙'))
  write('乙')
  await assert.rejects(apply(paths,stamp),/变化/)
  await run('add','-N','乙')
  await assert.rejects(apply(paths,stamp),/未跟踪/)
  assert.equal(read('甲'),'保留')
  assert.equal(read('乙'),'保留')
  assert.equal(read('原乙'),'已修改')
})

test('拒绝目录、链接、嵌套仓库、忽略项、索引中删除后重建的同名文件和越界路径',async()=>{
  const {root,write,read,run,preview}=await fixture()
  write('普通')
  write('忽略.log')
  write('链接一')
  linkSync(join(root,'链接一'),join(root,'链接二'))
  const other=mkdtempSync(join(tmp,'outside-'))
  writeFileSync(join(other,'保留.txt'),'外部')
  symlinkSync(other,join(root,'引用'),'junction')
  await run('init','-q','嵌套')
  write('嵌套/变动')
  await run('rm','--cached','-q','目录/已跟踪')
  write('目录/已跟踪','同名的本地内容')
  for(const name of ['目录/已跟踪','目录','引用','引用/保留.txt','链接一','嵌套/','嵌套/变动','忽略.log','../其他','.git/config',join(other,'保留.txt')]){
    await assert.rejects(preview(['普通',name]))
  }
  assert.equal(read('普通'),'保留')
  assert.equal(read('目录/已跟踪'),'同名的本地内容')
  assert.equal(read('嵌套/变动'),'保留')
  assert.equal(readFileSync(join(other,'保留.txt'),'utf8'),'外部')
})
