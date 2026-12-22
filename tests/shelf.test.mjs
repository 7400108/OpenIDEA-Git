import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// Git for Windows expands 8.3 aliases such as ADMINI~1.
const parent = realpathSync.native(tmpdir())
const tmp = mkdtempSync(join(parent, 'openidea-shelf-'))
assert.equal(dirname(tmp), parent)
after(() => rmSync(tmp, { recursive:true, force:true, maxRetries:3 }))

// git.mjs captures the environment at import time. Keep all fixtures isolated.
const original = process.env
after(() => { process.env=original })
process.env = {
  ...Object.fromEntries(Object.entries(original).filter(([name])=>!/^GIT_/i.test(name))),
  GIT_CONFIG_GLOBAL:join(tmp,'empty.gitconfig'), GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file',
  GIT_AUTHOR_NAME:'Tester', GIT_AUTHOR_EMAIL:'test@example.invalid',
  GIT_COMMITTER_NAME:'Tester', GIT_COMMITTER_EMAIL:'test@example.invalid'
}
const { git } = await import('../plugins/openidea-git/lib/git.mjs')
const { status } = await import('../plugins/openidea-git/lib/read.mjs')
const { action } = await import('../plugins/openidea-git/lib/actions.mjs')
const { createPlugin } = await import('../plugins/openidea-git/server.mjs')

async function repo(name, files=[]) {
  const root=join(tmp,name)
  mkdirSync(root)
  const run=(...args)=>git(root,args)
  await run('init','-q','-b','main')
  for (const file of files) writeFileSync(join(root,file),'初始')
  if (files.length) await run('add','--',...files)
  await run('commit','-q','--allow-empty','-m','初始化测试仓库')
  const {head,branch}=await status(root)
  return {root,run,head,act:(kind,data)=>action(root,{kind,head,branch,...data})}
}

test('搁置只包含勾选的已跟踪修改，保留其他文件和暂存区，应用后保留搁置记录',async()=>{
  const chosen='记录 [1].txt',other='记录 1.txt',staged='已暂存.txt',fresh='未跟踪.txt'
  const {root,run,act}=await repo('搁置 文件',[chosen,other,staged])
  for (const file of [chosen,other,staged,fresh]) writeFileSync(join(root,file),'修改 '+file)
  await run('add','--',staged)
  const tree=await run('write-tree')
  const message='暂停编辑'
  for (const invalid of [fresh,staged]) {
    await assert.rejects(act('shelve',{paths:[chosen,invalid],message}),/搁置|暂存/)
    assert.equal((await status(root)).stashes.length,0)
    assert.equal(readFileSync(join(root,chosen),'utf8'),'修改 '+chosen)
  }
  await act('shelve',{paths:[chosen],message})
  assert.equal(readFileSync(join(root,chosen),'utf8'),'初始')
  for (const file of [other,staged,fresh]) assert.equal(readFileSync(join(root,file),'utf8'),'修改 '+file)
  assert.equal(await run('write-tree'),tree)
  const {stashes}=await status(root)
  assert.equal(stashes.length,1)
  const [{hash,ref,subject}]=stashes
  assert.ok(subject.includes('[OpenIDEA Shelf] '+message))
  assert.equal(await run('diff','--name-only','-z',hash+'^1',hash,'--'),chosen+'\0')
  await act('apply',{ref,hash})
  assert.equal((await status(root)).stashes[0].hash,hash)
  assert.equal(await run('write-tree'),tree)
  for (const file of [chosen,other,staged,fresh]) assert.equal(readFileSync(join(root,file),'utf8'),'修改 '+file)
})

test('关联目录可以读取所属分支，但日志面板不提供工作树管理入口',async()=>{
  const {root,run,head}=await repo('主要 工作树')
  const sibling=join(tmp,'相邻 工作树')
  await run('worktree','add','-q','-b','codex/测试',sibling)
  const projects=[{path:root},{path:sibling}]
  for (const workspace of [root,sibling]) {
    let response
    const handle=createPlugin(reply=>{response=reply}, async()=>({selected:workspace,projects}))
    const read=async op=>{
      await handle({jsonrpc:'2.0',id:1,method:'tools/call',params:{
        name:'git_read',arguments:{op,workspace,root:workspace}
      }})
      assert.equal(response.error,undefined)
      return response.result
    }
    const snapshot=(await read('status')).structuredContent
    assert.equal(snapshot.root,workspace)
    assert.equal(snapshot.head,head)
    assert.equal(snapshot.branch,workspace===root?'main':'codex/测试')
    assert.equal((await read('worktrees')).isError,true)
  }
})
