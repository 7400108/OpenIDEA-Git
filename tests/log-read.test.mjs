import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const baseDir = realpathSync.native(tmpdir())
const tmp = mkdtempSync(join(baseDir, 'openidea-log-read-'))
assert.equal(dirname(tmp), baseDir)
after(()=>rmSync(tmp,{recursive:true,force:true,maxRetries:3}))
const original=process.env
after(()=>{process.env=original})
process.env={
  ...Object.fromEntries(Object.entries(original).filter(([key])=>!/^GIT_/i.test(key))),
  GIT_CONFIG_GLOBAL:join(tmp,'empty'),GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',
  GIT_AUTHOR_NAME:'李一',GIT_COMMITTER_NAME:'李一',
  GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_EMAIL:'test@example.invalid'
}
const {git}=await import('../plugins/openidea-git/lib/git.mjs')
const {diff,source}=await import('../plugins/openidea-git/lib/read.mjs')
const {comparison,lineHistory,patchText,repositoryFiles,revisionText}=await import('../plugins/openidea-git/lib/log-read.mjs')

async function fixture(){
  const root=mkdtempSync(join(tmp,'测试仓库-'))
  const run=(...args)=>git(root,args)
  const write=(path,text)=>writeFileSync(join(root,path),text)
  const commit=async (title,...args)=>{
    await run('add','-A')
    await run('commit','-qm',title,...args)
    return (await run('rev-parse','HEAD')).trim()
  }
  await run('init','-q','-b','main')
  await run('config','core.autocrlf','false')
  return {root,run,write,commit}
}

test('比较分叉提交使用明确两端，保留改名信息并安全定位对应文件',async()=>{
  const {root,run,write,commit}=await fixture()
  const oldPath='旧名.txt',path='--新 [文档].txt'
  write(oldPath,'保持原有内容\n')
  write('内容','共有版本\n')
  write('无改动','不变\n')
  const initial=await commit('共同起点')
  write('内容','左侧版本\n')
  write('待删除','左侧新增\n')
  const base=await commit('左侧修改')
  await run('switch','-qc','另一分支',initial)
  await run('mv','--',oldPath,path)
  const hash=await commit('右侧改名')
  write('内容','仅工作区有此版本\n')
  const snapshot=await run('status','--porcelain=v2','-z')
  const result=await comparison(root,{base,hash})
  assert.equal(result.left,1)
  assert.equal(result.right,1)
  assert.deepEqual(result.files.find(f=>f.status==='R'),{oldPath,path,status:'R'})
  assert.deepEqual(result.files.find(f=>f.status==='D'),{path:'待删除',status:'D'})
  const renamed=await diff(root,{base,hash,path,oldPath})
  assert.match(renamed.patch,/rename from 旧名.txt/)
  assert.match(renamed.patch,/rename to --新 \[文档\].txt/)
  const compared=await diff(root,{base,hash,path:'内容'})
  assert.match(compared.patch,/^-左侧版本$/m)
  assert.match(compared.patch,/^\+共有版本$/m)
  assert.doesNotMatch(compared.patch,/工作区有此版本/)
  assert.equal(compared.patchId,'')
  assert.equal((await source(root,{base,hash,path:'内容'})).path,join(root,'内容'))
  await assert.rejects(source(root,{base,hash,path:'无改动'}),/不属于/)
  await assert.rejects(source(root,{base,hash,path:'待删除'}),/删除/)
  await assert.rejects(source(root,{base,hash,path:oldPath}),/不属于/)
  await assert.rejects(diff(root,{base,hash,path,oldPath:'../越界'}),/路径/)
  assert.deepEqual((await comparison(root,{base:hash,hash})).files,[])
  assert.equal(await run('status','--porcelain=v2','-z'),snapshot)
})

test('比较工作区与复制补丁区分暂存和磁盘内容，不夹带其他路径',async()=>{
  const {root,run,write,commit}=await fixture()
  const path='--文档 [1].txt',other='--文档 1.txt'
  write(path,'初始\n')
  write(other,'初始\n')
  const base=await commit('添加两个相似文件')
  write(path,'已暂存内容\n')
  await run('add','--',path)
  write(path,'工作区内容\n')
  write(other,'不应出现在补丁中\n')
  write('未跟踪','临时文件\n')
  const snapshot=await run('status','--porcelain=v2','-z')
  const info=await comparison(root,{base})
  assert.equal(info.hash,'')
  assert.deepEqual(info.files.map(f=>f.path).sort(),[path,other].sort())
  assert.equal((await source(root,{base,path})).path,join(root,path))
  const local=await diff(root,{base,path})
  assert.match(local.patch,/^\+工作区内容$/m)
  assert.equal(local.patchId,'')
  const staged=await patchText(root,{paths:[path],staged:true})
  const work=await patchText(root,{paths:[path]})
  assert.match(staged.text,/^\+已暂存内容$/m)
  assert.match(work.text,/^\+工作区内容$/m)
  assert.doesNotMatch(staged.text+work.text,/不应出现在补丁中/)
  await git(root,['apply','--check','--cached','--reverse','-'],{input:staged.text})
  await git(root,['apply','--check','--reverse','-'],{input:work.text})
  await assert.rejects(patchText(root,{paths:[path],staged:'false'}),/暂存区参数/)
  await assert.rejects(patchText(root,{paths:['未跟踪']}),/没有可导出/)
  await assert.rejects(patchText(root,{paths:['../越界']}),/路径/)
  await assert.rejects(patchText(root,{paths:Array(501).fill(path)}),/500/)
  assert.equal(await run('status','--porcelain=v2','-z'),snapshot)
})

test('历史文件浏览和逐行注释精确读取所选版本，限制二进制和过大文件',async()=>{
  const {root,run,write,commit}=await fixture()
  mkdirSync(join(root,'目录'))
  const path='目录/--文档 [1].txt',original='保留\n\n第一版\n\tauthor 禁止误读\n'
  write(path,original)
  write('二进制',Buffer.from([0,1,2,3]))
  write('过大','a'.repeat(1024*1024+1))
  write('过多行','行\n'.repeat(5001))
  const first=await commit('添加历史文件')
  const revised=original.replace('第一版','第二版')
  write(path,revised)
  const hash=await commit('修改第三行','--author=王二 <other@example.invalid>')
  await run('rm','-q','--',path)
  const current=await commit('移除文件')
  assert.deepEqual((await repositoryFiles(root,{hash})).paths.sort(),[path,'二进制','过大','过多行'].sort())
  assert.equal((await revisionText(root,{hash:first,path})).text,original)
  assert.equal((await revisionText(root,{hash,path})).text,revised)
  assert.deepEqual((await lineHistory(root,{hash,path})).lines,[
    {id:first,author:'李一',text:'保留'}, {id:first,author:'李一',text:''},
    {id:hash,author:'王二',text:'第二版'}, {id:first,author:'李一',text:'\tauthor 禁止误读'}
  ])
  await assert.rejects(revisionText(root,{hash:current,path}),/没有此文件/)
  await assert.rejects(revisionText(root,{hash,path:'目录'}),/没有此文件/)
  for(const read of [revisionText,lineHistory]){
    await assert.rejects(read(root,{hash,path:'../秘密'}),/路径/)
    await assert.rejects(read(root,{hash,path:'二进制'}),/二进制/)
    await assert.rejects(read(root,{hash,path:'过大'}),/1 MiB/)
  }
  await assert.rejects(lineHistory(root,{hash,path:'过多行'}),/5000/)
})

test('根提交补丁含二进制，合并补丁仅相对第一父提交，不能访问不可达对象',async()=>{
  const {root,run,write,commit}=await fixture()
  write('二进制',Buffer.from([0,255,128]))
  const base=await commit('初始化二进制文件')
  assert.match((await patchText(root,{hash:base})).text,/GIT binary patch/)
  await run('switch','-qc','功能')
  write('功能内容','新增功能\n')
  await commit('实现功能')
  await run('switch','-q','main')
  write('主线内容','仅主线\n')
  await commit('补充主线')
  await run('merge','--no-ff','-qm','合并功能','功能')
  const hash=(await run('rev-parse','HEAD')).trim()
  const {text}=await patchText(root,{hash})
  assert.match(text,/^\+新增功能$/m)
  assert.doesNotMatch(text,/主线内容|仅主线/)
  await git(root,['apply','--check','--reverse','-'],{input:text})
  const orphan=(await run('commit-tree',(await run('rev-parse','HEAD^{tree}')).trim(),'-m','独立记录')).trim()
  for(const read of [patchText,repositoryFiles,revisionText,lineHistory]){
    await assert.rejects(read(root,{hash:orphan,path:'功能内容'}),/可见/)
  }
  await assert.rejects(comparison(root,{base,hash:orphan}),/可见/)
  await assert.rejects(comparison(root,{base:orphan}),/可见/)
  await assert.rejects(comparison(root,{base:'--help',hash}),/提交 ID/)
})

test('首次提交前，工作区补丁包含暂存后的二次修改',async()=>{
  const {root,run,write}=await fixture()
  const paths=['新文件']
  write(paths[0],'暂存版本\n')
  await run('add','--',...paths)
  write(paths[0],'工作版本\n')
  assert.match((await patchText(root,{paths,staged:true})).text,/^\+暂存版本$/m)
  assert.match((await patchText(root,{paths})).text,/^\+工作版本$/m)
})
