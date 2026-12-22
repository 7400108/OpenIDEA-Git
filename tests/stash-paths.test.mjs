import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const parent = realpathSync.native(tmpdir())
const tmp = mkdtempSync(join(parent, 'openidea-stash-paths-'))
assert.equal(dirname(tmp), parent)
const env = process.env
after(() => {
  process.env = env
  rmSync(tmp, {recursive:true,force:true,maxRetries:3})
})
process.env = {
  ...Object.fromEntries(Object.entries(env).filter(([name])=>!/^GIT_/i.test(name))),
  GIT_CONFIG_GLOBAL:join(tmp,'empty.gitconfig'), GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file',
  GIT_AUTHOR_NAME:'测试', GIT_AUTHOR_EMAIL:'test@example.invalid',
  GIT_COMMITTER_NAME:'测试', GIT_COMMITTER_EMAIL:'test@example.invalid'
}
const { git } = await import('../plugins/openidea-git/lib/git.mjs')
const { stashPaths } = await import('../plugins/openidea-git/lib/stash-paths.mjs')

async function fixture() {
  const root = mkdtempSync(join(tmp,'repo-'))
  const run = (...args) => git(root,args)
  const put = (path, content) => writeFileSync(join(root,path),content)
  const get = path => readFileSync(join(root,path),'utf8')
  await run('init','-q','-b','main')
  for (const path of ['src','src-old']) mkdirSync(join(root,path))
  for (const path of ['src/改动 [1]','src/改动 1','src/删除','src/旧名','src-old/a']) put(path,'原版 '+path)
  await run('add','--all')
  await run('commit','-qm','初始化贮藏测试')
  const head = (await run('rev-parse','HEAD')).trim()
  put('src-old/a','目录外暂存')
  await run('add','--','src-old/a')
  put('src-old/a','目录外工作版本')
  put('src-old/b','目录外未跟踪')
  async function outside() {
    assert.equal(await run('show',':src-old/a'),'目录外暂存')
    assert.equal(get('src-old/a'),'目录外工作版本')
    assert.equal(get('src-old/b'),'目录外未跟踪')
  }
  const stash = paths=>stashPaths(root,{head,paths,message:'保存指定更改'})
  return {root,run,put,get,head,outside,stash}
}

test('贮藏分别保留所选文件的暂存版本、工作版本和未跟踪版本，应用后不覆盖其他文件',async()=>{
  const {root,run,put,get,head,outside,stash} = await fixture()
  const a='src/改动 [1]', other='src/改动 1', fresh='src/新增 [1]', added='src/已添加'
  put(a,'暂存内容')
  put(added,'暂存新增')
  await run('add','--',a,added)
  put(a,'工作内容')
  put(other,'同级未选中')
  put(fresh,'尚未跟踪')
  await run('mv','--','src/旧名','src/新名')
  unlinkSync(join(root,'src/删除'))
  const {hash} = await stash([a,added,fresh,'src/旧名','src/新名','src/删除'])
  assert.equal((await run('rev-parse','refs/stash')).trim(),hash)
  assert.equal(await run('show',hash+':'+a),'工作内容')
  assert.equal(await run('show',hash+'^2:'+a),'暂存内容')
  assert.equal(await run('ls-tree','--name-only','-r','-z',hash+'^3'),fresh+'\0')
  for (const tree of [hash,hash+'^2']) {
    assert.equal(await run('diff','--name-only',head,tree,'--','src-old',other),'')
  }
  assert.equal(get(other),'同级未选中')
  assert.equal(await run('status','--porcelain','-z','--','src'),' M '+other+'\0')
  await outside()
  await run('stash','apply',hash)
  assert.equal(get(a),'工作内容')
  assert.equal(get(added),'暂存新增')
  assert.equal(get(other),'同级未选中')
  assert.equal(get(fresh),'尚未跟踪')
  assert.equal(get('src/新名'),'原版 src/旧名')
  assert.ok(!existsSync(join(root,'src/删除')) && !existsSync(join(root,'src/旧名')))
  await outside()
})

test('仅贮藏已暂存删除时能还原原文件，且能通过标准 Git 恢复删除改动',async()=>{
  const {root,run,get,outside,stash} = await fixture()
  await run('rm','--','src/删除')
  const {hash} = await stash(['src/删除'])
  assert.equal(get('src/删除'),'原版 src/删除')
  assert.equal(await run('status','--porcelain','--','src'),'')
  await run('stash','apply',hash)
  assert.ok(!existsSync(join(root,'src/删除')))
  assert.equal(await run('diff','--name-status','HEAD','--','src'),'D\tsrc/删除\n')
  await outside()
})

test('纯未跟踪文件可单独贮藏，非法或失效的范围不修改文件和贮藏列表', async()=>{
  const {root,run,put,get,head,outside,stash} = await fixture()
  const path='src/--新文件 [1].txt'
  put(path,'未跟踪')
  await assert.rejects(stash([]))
  await assert.rejects(stash([path,'../其他']))
  await assert.rejects(stash([path,'src/旧名']))
  assert.equal(await run('stash','list'),'')
  assert.equal(get(path),'未跟踪')
  const {hash} = await stash([path])
  assert.equal(await run('diff','--name-only',head,hash),'')
  assert.equal(await run('diff','--name-only',head,hash+'^2'),'')
  assert.ok(!existsSync(join(root,path)))
  await run('stash','apply',hash)
  assert.equal(get(path),'未跟踪')
  await outside()
})
