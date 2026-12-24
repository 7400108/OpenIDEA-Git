import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const tmp = mkdtempSync(join(resolve(tmpdir()), 'openidea-batch-'))
assert.equal(dirname(tmp),resolve(tmpdir()))
after(() => rmSync(tmp,{recursive:true,force:true,maxRetries:3}))
const prior = process.env
after(() => {process.env = prior})
process.env = {
  ...Object.fromEntries(Object.entries(prior).filter(([key]) => !/^GIT_/i.test(key))),
  GIT_CONFIG_GLOBAL:join(tmp,'empty'), GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file',
  GIT_AUTHOR_NAME:'测试', GIT_COMMITTER_NAME:'测试',
  GIT_AUTHOR_EMAIL:'test@example.invalid', GIT_COMMITTER_EMAIL:'test@example.invalid'
}
const { git } = await import('../plugins/openidea-git/lib/git.mjs')
const { status } = await import('../plugins/openidea-git/lib/read.mjs')
const { revisionAction } = await import('../plugins/openidea-git/lib/revision-actions.mjs')
const { batchAction } = await import('../plugins/openidea-git/lib/batch.mjs')

async function fixture() {
  const root = mkdtempSync(join(tmp,'仓库-'))
  const run = (...args) => git(root,args)
  await run('init','-q','-b','main')
  await run('config','core.autocrlf','false')
  const head = async () => (await run('rev-parse','HEAD')).trim()
  const write = (text,path='内容') => writeFileSync(join(root,path),text+'\n')
  const read = (path='内容') => readFileSync(join(root,path),'utf8').trim()
  const add = async (text,path='内容') => {
    write(text,path)
    await run('add','--',path)
    await run('commit','-qm',text)
    return head()
  }
  const state = () => status(root)
  const act = async (kind,hashes,extra={}) => {
    const s = await state()
    const d = {head:s.head,branch:s.branch,operation:s.operation,kind,hashes,confirm:hashes?.join(','),...extra}
    return hashes ? batchAction(root,s,d) : revisionAction(root,s,d)
  }
  const initial = await add('初始内容')
  return {root,run,head,write,read,add,state,act,initial}
}

test('同一文件按给定顺序拣选，再倒序回退，每个变更保留单独的提交',async () => {
  const {run,add,act,read,state} = await fixture()
  await run('switch','-c','topic')
  const a = await add('第一项')
  const b = await add('第二项')
  await run('switch','main')
  assert.deepEqual(await act('cherryPickMany',[a,b]),{count:2})
  assert.equal(read(),'第二项')
  assert.deepEqual(await act('revertMany',[b,a]),{count:2})
  assert.equal(read(),'初始内容')
  const log = await run('log','-2','--format=%B')
  assert.match(log,/回退提交：第一项[\s\S]*回退提交：第二项/)
  assert.doesNotMatch(log,/Revert|This reverts/)
  assert.equal((await state()).operation,'')
})

test('批量拣选中途冲突，可以中止还原整个序列，也可解决后继续完成余下的提交',async () => {
  const {run,add,act,head,read,write,state} = await fixture()
  await run('switch','-c','topic')
  const hashes = [await add('前一项','前'),await add('分支更改'),await add('后一项','后')]
  await run('switch','main')
  const before = await add('本地修改')
  await assert.rejects(act('cherryPickMany',hashes),/拣选已暂停/)
  assert.equal((await state()).operation,'cherry-pick')
  assert.equal(read('前'),'前一项')
  await assert.rejects(act('continueOperation'),/解决冲突/)
  await act('abortOperation')
  assert.equal(await head(),before)
  assert.deepEqual((await state()).files,[])
  await assert.rejects(act('cherryPickMany',hashes),/拣选已暂停/)
  write('手工解决')
  await run('add','内容')
  await act('continueOperation')
  assert.equal(read(),'手工解决')
  assert.equal(read('后'),'后一项')
  assert.equal((await state()).operation,'')
})

test('批量回退冲突可跳过，后续回退仍按顺序执行',async () => {
  const {run,add,act,read,state} = await fixture()
  const a = await add('独立更改','其他文件')
  const b = await add('已被修改')
  await add('需保留的修改')
  await assert.rejects(act('revertMany',[b,a]),/回退已暂停/)
  assert.equal((await state()).operation,'revert')
  await act('skipOperation')
  assert.equal(read(),'需保留的修改')
  assert.equal(await run('ls-files','其他文件'),'')
  assert.match(await run('log','-1','--format=%s'),/回退提交：独立更改/)
  assert.equal((await state()).operation,'')
})

test('批量回退冲突解决后继续，保留手动修改和中文提交说明',async () => {
  const {run,add,act,read,state,write} = await fixture()
  const a = await add('独立更改','其他文件')
  const b = await add('已被修改')
  await add('最新的修改')
  await assert.rejects(act('revertMany',[b,a]),/回退已暂停/)
  write('解决冲突后的内容')
  await run('add','内容')
  await act('continueOperation')
  assert.equal(read(),'解决冲突后的内容')
  assert.equal(await run('ls-files','其他文件'),'')
  assert.match(await run('log','-2','--format=%s'),/回退提交：独立更改\n回退提交：已被修改/)
  assert.equal((await state()).operation,'')
})

test('整批预检拒绝错误数量、重复、过期确认、隐藏对象、合并提交、未跟踪或忽略文件碰撞',async () => {
  const {initial,root,run,head,act,add,read,write} = await fixture()
  await run('switch','-c','topic')
  const a = await add('第一项')
  const b = await add('第二项','私有')
  await run('switch','main')
  await run('merge','--no-ff','-m','合并功能分支','topic')
  const merge = await head()
  await run('switch','-c','base',initial)
  const invisible = (await git(root,['commit-tree','HEAD^{tree}','-m','未发布的提交'])).trim()
  const pick = (hashes,extra) => act('cherryPickMany',hashes,extra)
  for (const hashes of [[a],[a,a],Array(51).fill(a)]) await assert.rejects(pick(hashes),/2 至 50/)
  await assert.rejects(pick([a,b],{confirm:[b,a].join(',')}),/顺序/)
  await assert.rejects(pick([a,b],{head:a}),/已变化/)
  await assert.rejects(pick([a,b],{branch:'main'}),/已变化/)
  await assert.rejects(pick([a,'--skip']),/提交 ID/)
  await assert.rejects(pick([a,invisible]),/可见/)
  await assert.rejects(pick([a,merge]),/合并提交/)
  write('未跟踪的本地内容','私有')
  await assert.rejects(pick([a,b]),/干净/)
  write('私有','.git/info/exclude')
  await assert.rejects(pick([a,b]),/覆盖/)
  assert.equal(read('私有'),'未跟踪的本地内容')
  assert.equal(await head(),initial)
})
