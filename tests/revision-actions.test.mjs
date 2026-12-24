import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const tmp = mkdtempSync(join(resolve(tmpdir()), 'openidea-revisions-'))
assert.equal(dirname(tmp), resolve(tmpdir()))
after(() => rmSync(tmp, {recursive:true,force:true,maxRetries:3}))
const prior = process.env
after(() => {process.env = prior})
process.env = {
  ...Object.fromEntries(Object.entries(prior).filter(([key]) => !/^GIT_/i.test(key))),
  GIT_CONFIG_GLOBAL:join(tmp, 'empty'), GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file',
  GIT_AUTHOR_NAME:'测试', GIT_COMMITTER_NAME:'测试',
  GIT_AUTHOR_EMAIL:'test@example.invalid', GIT_COMMITTER_EMAIL:'test@example.invalid'
}
const { git } = await import('../plugins/openidea-git/lib/git.mjs')
const { status } = await import('../plugins/openidea-git/lib/read.mjs')
const { revisionAction, reachableCommit } = await import('../plugins/openidea-git/lib/revision-actions.mjs')

async function fixture() {
  const root = mkdtempSync(join(tmp,'工作区-'))
  const run = (...args) => git(root,args)
  await run('init','-q','-b','main')
  await run('config','core.autocrlf','false')
  const rev = async (name='HEAD') => (await run('rev-parse',name)).trim()
  const write = (content, file='文件') => writeFileSync(join(root,file),content+'\n')
  const read = (file='文件') => readFileSync(join(root,file),'utf8').trim()
  const log = async () => (await run('log','--format=%s')).trim().split('\n')
  const add = async (subject, file='文件') => {
    write(subject,file)
    await run('add','--',file)
    await run('commit','-qm',subject)
    return rev()
  }
  const act = async (kind,hash,opts={}) => {
    const s = await status(root)
    return revisionAction(root,s,{head:s.head,branch:s.branch,operation:s.operation,kind,hash,...opts})
  }
  const reset = async (mode,hash) => {
    const {stamp}=await act('previewReset',hash)
    return act('resetCommit',hash,{mode,stamp,confirm:hash})
  }
  const first = await add('初始')
  return {root,run,rev,act,add,read,write,log,reset,first}
}

test('软、混合、保留、硬重置符合 Git 语义，撤销最近提交保留修改', async () => {
  const {run,rev,act,add,read,write,reset,first}=await fixture()
  const second=await add('第二次')
  await run('branch','保留',second)
  await reset('soft',first)
  assert.equal(await rev(),first)
  assert.equal((await run('show',':文件')).trim(),'第二次')
  await reset('mixed',first)
  assert.equal((await run('show',':文件')).trim(),'初始')
  assert.equal(read(),'第二次')
  await assert.rejects(reset('keep',second))
  assert.equal(await rev(),first)
  await reset('hard',first)
  assert.equal(read(),'初始')
  await reset('keep',second)
  write('继续编辑')
  await act('undoCommit',second)
  assert.equal(await rev(),first)
  assert.equal((await run('show',':文件')).trim(),'第二次')
  assert.equal(read(),'继续编辑')
  await assert.rejects(act('undoCommit',first),/父提交/)
})

test('重置拒绝错目标、过期票据、内容变化和未跟踪或忽略文件冲突',async()=>{
  const {act,run,add,rev,read,write,first}=await fixture()
  const target=await add('新内容','新增')
  await run('branch','目标')
  await run('switch','-q','-c','当前',first)
  write('已暂存')
  await run('add','文件')
  write('已修改')
  const {stamp,tracked,staged,commits}=await act('previewReset',first)
  assert.deepEqual([tracked,staged,commits],[1,1,0])
  const options={stamp,confirm:first,mode:'hard'}
  await assert.rejects(act('resetCommit',first,{...options,mode:'--hard'}),/方式/)
  await assert.rejects(act('resetCommit',first,{...options,confirm:target}),/确认/)
  await assert.rejects(act('resetCommit',target,{...options,confirm:target}),/变化/)
  write('新修改')
  await assert.rejects(act('resetCommit',first,options),/变化/)
  const next=await act('previewReset',first)
  await run('add','文件')
  await assert.rejects(act('resetCommit',first,{...options,stamp:next.stamp}),/变化/)
  write('私人资料','新增')
  for(const ignore of [false,true]){
    if(ignore)write('新增','.gitignore')
    const preview=await act('previewReset',target)
    await assert.rejects(act('resetCommit',target,{mode:'hard',confirm:target,stamp:preview.stamp}),/覆盖/)
    assert.equal(read('新增'),'私人资料')
    assert.equal(read(),'新修改')
    assert.equal(await rev(),first)
  }
})

test('提交必须可达，允许检出分离版本并查看仅 HEAD 可达的提交',async()=>{
  const {root,run,rev,act,add,first}=await fixture()
  const second=await add('第二个提交')
  const orphan=(await run('commit-tree',await rev('HEAD^{tree}'),'-m','不可达记录')).trim()
  await assert.rejects(reachableCommit(root,orphan),/可见/)
  await assert.rejects(act('checkoutCommit','-bad'),/提交 ID/)
  await assert.rejects(act('revertCommit',first,{head:first}),/变化/)
  await assert.rejects(act('checkoutCommit',first,{branch:'另一分支'}),/变化/)
  assert.equal(await rev(),second)
  await act('checkoutCommit',first)
  assert.equal((await status(root)).branch,'')
  const detached=await add('仅在分离状态的提交')
  assert.equal((await reachableCommit(root,detached)).hash,detached)
  await assert.rejects(act('rewordCommit',detached,{message:'修改'}),/本地分支/)
})

test('修改最新提交说明不提交暂存内容，拒绝改写远程可见的提交',async()=>{
  const {run,rev,act,add,write,log,first}=await fixture()
  const second=await add('第二个提交')
  write('额外暂存')
  await run('add','文件')
  write('额外修改')
  await assert.rejects(act('rewordCommit',first,{message:'拒绝'}),/最新提交/)
  await assert.rejects(act('rewordCommit',second,{message:' '}),/提交说明/)
  await act('rewordCommit',second,{message:'修改提交说明'})
  assert.deepEqual(await log(),['修改提交说明','初始'])
  assert.equal((await run('show','HEAD:文件')).trim(),'第二个提交')
  assert.equal((await run('show',':文件')).trim(),'额外暂存')
  const head=await rev()
  await run('update-ref','refs/remotes/origin/main',head)
  for(const kind of ['rewordCommit','undoCommit'])await assert.rejects(act(kind,head,{message:'修改'}),/远程/)
  assert.equal(await rev(),head)
})

test('拣选和回退创建独立记录，支持指定合并父线，保留现有提交',async()=>{
  const {act,run,rev,add,log,read,first}=await fixture()
  await run('switch','-qc','新分支')
  const feature=await add('新功能')
  await run('switch','-q','main')
  await act('cherryPick',feature)
  assert.equal(read(),'新功能')
  const applied=await rev()
  await act('revertCommit',applied)
  assert.equal(await rev('HEAD^'),applied)
  assert.match((await log())[0],/^回退提交/)
  assert.equal(read(),'初始')
  await run('switch','-qc','待合并',first)
  await add('另一项功能','附加')
  await run('switch','-q','main')
  await run('merge','--no-ff','-qm','合并功能','待合并')
  const merge=await rev()
  await assert.rejects(act('revertCommit',merge),/主线/)
  await assert.rejects(act('cherryPick',merge,{mainline:3}),/主线/)
  await act('revertCommit',merge,{mainline:1})
  assert.equal((await run('ls-files','附加')).trim(),'')
  await act('cherryPick',merge,{mainline:1})
  assert.equal(read('附加'),'另一项功能')
})

test('拣选和回退冲突支持中止、解决并继续，拒绝错误的操作状态',async()=>{
  const {act,run,rev,root,read,add,write,first}=await fixture()
  const old=await add('修改一')
  const latest=await add('修改二')
  await assert.rejects(act('revertCommit',old))
  assert.equal((await status(root)).operation,'revert')
  await assert.rejects(act('abortOperation',undefined,{operation:'merge'}),/操作/)
  await assert.rejects(act('continueOperation'),/冲突/)
  await assert.rejects(act('undoCommit',latest),/冲突/)
  await act('abortOperation')
  assert.equal(read(),'修改二')
  assert.equal(await rev(),latest)
  await run('switch','-qc','分支',first)
  const feature=await add('其他修改')
  await run('switch','-q','main')
  await assert.rejects(act('cherryPick',feature))
  assert.equal((await status(root)).operation,'cherry-pick')
  write('已解决')
  await run('add','文件')
  await act('continueOperation')
  assert.equal(await rev('HEAD^'),latest)
  assert.equal(read(),'已解决')
  await assert.rejects(act('abortOperation'),/操作/)
})

test('压缩保留最终树，丢弃未推送的线性提交，可变基到选中提交',async()=>{
  const {act,run,rev,add,log,first}=await fixture()
  const second=await add('第二项')
  await add('第三项','附加')
  const finalTree=await rev('HEAD^{tree}')
  await assert.rejects(act('squashCommits',second,{message:'合并说明'}),/确认/)
  await act('squashCommits',second,{message:'合并说明',confirm:second})
  assert.equal(await rev('HEAD^{tree}'),finalTree)
  assert.equal(await rev('HEAD^'),first)
  assert.deepEqual(await log(),['合并说明','初始'])
  const dropped=await add('待丢弃','另一项')
  await add('保留记录','最后一项')
  await act('dropCommit',dropped,{confirm:dropped})
  assert.deepEqual(await log(),['保留记录','合并说明','初始'])
  assert.equal((await run('ls-files','另一项')).trim(),'')
  await run('switch','-qc','上游',first)
  const upstream=await add('新上游提交','上游文件')
  await run('switch','-q','main')
  await assert.rejects(act('dropCommit',upstream,{confirm:upstream}),/当前分支/)
  await act('rebaseOntoCommit',upstream,{confirm:upstream})
  assert.deepEqual(await log(),['保留记录','合并说明','新上游提交','初始'])
})

test('合并与变基冲突只允许继续、中止或跳过对应的 Git 操作',async()=>{
  const {root,run,rev,act,add,read,write,first}=await fixture()
  const main=await add('主分支修改')
  await run('switch','-qc','功能分支',first)
  const feature=await add('功能分支修改')
  await run('switch','-q','main')
  await assert.rejects(act('rebaseOntoCommit',feature,{confirm:feature}))
  assert.equal((await status(root)).operation,'rebase')
  await act('abortOperation')
  assert.equal(await rev(),main)
  await assert.rejects(run('merge','--no-ff','-m','合并功能','功能分支'))
  assert.equal((await status(root)).operation,'merge')
  await assert.rejects(act('skipOperation'),/跳过合并/)
  await assert.rejects(act('continueOperation'),/冲突/)
  write('已手动合并')
  await run('add','文件')
  await act('continueOperation')
  assert.equal(await rev('HEAD^2'),feature)
  assert.equal(read(),'已手动合并')
  await run('switch','-qc','另一分支',main)
  await assert.rejects(act('rebaseOntoCommit',feature,{confirm:feature}))
  await act('skipOperation')
  assert.equal(await rev(),feature)
  assert.equal((await status(root)).operation,'')
})

test('跟进修正和压缩提交只取确认过的暂存区，目标可为非最新提交',async()=>{
  const {act,run,rev,add,write,read,log,first}=await fixture()
  const before=await add('另一提交','额外')
  write('第一次修正')
  await run('add','文件')
  const tree=(await run('write-tree')).trim()
  await assert.rejects(act('fixupCommit',first,{tree:before}),/暂存区/)
  write('未暂存修改')
  await act('fixupCommit',first,{tree})
  assert.equal(await rev('HEAD^'),before)
  assert.equal((await log())[0],'fixup! 初始')
  assert.equal((await run('show','HEAD:文件')).trim(),'第一次修正')
  assert.equal(read(),'未暂存修改')
  await run('add','文件')
  await act('squashInto',first,{tree:(await run('write-tree')).trim(),message:'补充业务说明'})
  assert.equal((await log())[0],'squash! 初始')
  assert.match(await run('log','-1','--format=%B'),/补充业务说明/)
  assert.equal(await run('status','--porcelain'),'')
})

test('交互式变基支持重新排序、改名、丢弃、修正、压缩，编辑器隔离说明与路径',async()=>{
  const {root,act,run,rev,add,log,first}=await fixture()
  const a=await add('第一项','a')
  const b=await add('第二项','b')
  const c=await add('第三项','c')
  const d=await add('第四项','d')
  const e=await add('第五项','e')
  const f=await add('第六项','f')
  const {commits}=await act('previewRebase',a)
  assert.deepEqual(commits.map(item=>item.hash),[a,b,c,d,e,f])
  const renamed='改名后仍然保留 "特殊字符" $HOME & 说明'
  const plan=[
    {hash:c,action:'reword',message:renamed},
    {hash:b,action:'pick'},
    {hash:a,action:'fixup'},
    {hash:d,action:'drop'},
    {hash:e,action:'squash',message:'第二项合并说明'},
    {hash:f,action:'pick'}
  ]
  const replay=steps=>act('interactiveRebase',a,{confirm:a,plan:steps})
  await assert.rejects(replay([...plan.slice(1),plan[1]]),/重复/)
  await assert.rejects(replay([{...plan[0],action:'exec'},...plan.slice(1)]),/不支持/)
  await assert.rejects(replay([{...plan[0],action:'fixup'},...plan.slice(1)]),/保留/)
  await assert.rejects(replay(plan.map(item=>({...item,action:'drop'}))),/至少/)
  assert.equal(await rev(),f)
  const dir=mkdtempSync(join(tmp,"临时 空间 ' 与 & 符号-"))
  const tempEnv=process.env
  process.env={...tempEnv,TMPDIR:dir,TEMP:dir,TMP:dir}
  try {await replay(plan)} finally {process.env=tempEnv}
  assert.deepEqual(await log(),['第六项','第二项合并说明',renamed,'初始'])
  assert.equal(await rev('HEAD~3'),first)
  assert.equal((await run('ls-files','d')).trim(),'')
  assert.equal((await run('ls-files','a','b','c','e','f')).trim(),'a\nb\nc\ne\nf')
  assert.equal((await status(root)).operation,'')
  assert.equal((await run('worktree','list','--porcelain')).match(/^worktree /gm).length,1)
})

test('交互式变基冲突不修改原工作区，失效计划和已推送提交被拒绝',async()=>{
  const {root,act,run,rev,add,read}=await fixture()
  const a=await add('第一次编辑')
  const b=await add('冲突编辑')
  const plan=[{hash:a,action:'drop'},{hash:b,action:'pick'}]
  await assert.rejects(act('interactiveRebase',a,{confirm:a,plan}),/工作区未改动/)
  assert.equal(await rev(),b)
  assert.equal(read(),'冲突编辑')
  assert.equal((await status(root)).operation,'')
  assert.equal((await run('worktree','list','--porcelain')).match(/^worktree /gm).length,1)
  await add('更新记录')
  await assert.rejects(act('interactiveRebase',a,{confirm:a,plan}),/不一致/)
  await run('update-ref','refs/remotes/origin/main',a)
  await assert.rejects(act('previewRebase',a),/远程/)
})

