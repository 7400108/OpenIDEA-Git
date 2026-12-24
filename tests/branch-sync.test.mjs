import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const tmp = mkdtempSync(join(resolve(tmpdir()), 'openidea-sync-'))
assert.equal(dirname(tmp), resolve(tmpdir()))
after(() => rmSync(tmp, {recursive:true, force:true, maxRetries:3}))
const env = process.env
after(() => { process.env = env })
process.env = {
  ...Object.fromEntries(Object.entries(env).filter(([key]) => !/^GIT_/i.test(key))),
  GIT_CONFIG_GLOBAL:join(tmp,'empty.gitconfig'), GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file',
  GIT_AUTHOR_NAME:'Tester', GIT_COMMITTER_NAME:'Tester',
  GIT_AUTHOR_EMAIL:'test@example.invalid', GIT_COMMITTER_EMAIL:'test@example.invalid'
}
const { git } = await import('../plugins/openidea-git/lib/git.mjs')
const { status } = await import('../plugins/openidea-git/lib/read.mjs')
const { action } = await import('../plugins/openidea-git/lib/actions.mjs')

async function fixture() {
  const dir = mkdtempSync(join(tmp,'test-')), repo = join(dir,'local'), bare = join(dir,'origin.git')
  const peer = (...args) => git(dir, args)
  const run = (...args) => git(repo, args)
  await peer('init','--bare','-b','main',bare)
  await peer('init','-q','-b','main')
  await peer('remote','add','origin',bare)
  writeFileSync(join(dir,'readme'),'初始值\n')
  await peer('add','readme')
  await peer('commit','-qm','初始化远程分支')
  await peer('push','origin','main')
  await peer('clone','-q',bare,repo)
  const branch = async name => (await status(repo)).branches.find(b => !b.remote && b.name === name)
  const request = async (name='main') => {
    const {head,branch,branches} = await status(repo)
    const {hash,upstream} = branches.find(b => !b.remote && b.name === name)
    return {kind:'updateBranch',head,branch,name,hash,upstream}
  }
  const fetch = async () => action(repo,{...await request(),kind:'fetch',remote:'origin'})
  return {dir,repo,peer,run,branch,request,fetch}
}

test('抓取只刷新跟踪分支，远端新增提交后更新当前分支并返回实际数量', async () => {
  const {repo,peer,run,branch,request,fetch}=await fixture()
  const first=await request()
  const fetchHead=join(repo,'.git','FETCH_HEAD')
  writeFileSync(fetchHead,'保留原记录')
  await peer('commit','--allow-empty','-qm','第一次更新')
  await peer('tag','远程标签')
  await peer('push','--tags','origin','main')
  await run('config','fetch.prune','true')
  await run('config','fetch.pruneTags','true')
  await run('update-ref','refs/remotes/origin/保留',first.hash)
  await fetch()
  let b=await branch('main')
  assert.deepEqual([b.upstreamRemote,b.upstream,b.ahead,b.behind,b.hash],['origin','origin/main',0,1,first.hash])
  assert.equal(await run('tag','-l'),'')
  assert.equal((await run('rev-parse','refs/remotes/origin/保留')).trim(),first.hash)
  assert.equal(readFileSync(fetchHead,'utf8'),'保留原记录')
  await peer('commit','--allow-empty','-qm','第二次更新')
  await peer('push','origin','main')
  assert.deepEqual(await action(repo,first),{updated:true,count:2})
  b=await branch('main')
  assert.equal(b.hash,(await peer('rev-parse','HEAD')).trim())
  assert.equal(b.behind,0)
  await assert.rejects(action(repo,first),/变化/)
  assert.deepEqual(await action(repo,await request()),{updated:false,count:0})
  await run('config','--add','remote.origin.fetch','+refs/heads/*:refs/heads/*')
  await assert.rejects(fetch(),/抓取配置/)
  await run('config','remote.origin.mirror','true')
  await assert.rejects(fetch(),/镜像/)
})

test('更新非当前异名分支不切换工作树，拒绝其他工作树占用或上游已删除的分支', async () => {
  const {dir,repo,peer,run,branch,request,fetch}=await fixture()
  const name='codex/本地', remote='feature/远程'
  await peer('push','origin','HEAD:refs/heads/'+remote)
  await fetch()
  await run('branch','--track',name,'origin/'+remote)
  await peer('commit','--allow-empty','-qm','更新远端功能分支')
  await peer('push','origin','HEAD:refs/heads/'+remote)
  await fetch()
  const b=await branch(name)
  assert.deepEqual([b.upstream,b.behind,b.current],['origin/'+remote,1,false])
  const update=await request(name)
  writeFileSync(join(repo,'readme'),'进行中的本地编辑')
  await assert.rejects(action(repo,{...update,upstream:'origin/main'}),/变化/)
  assert.deepEqual(await action(repo,update),{updated:true,count:1})
  assert.equal(await run('rev-parse',name),await peer('rev-parse','HEAD'))
  assert.equal((await run('rev-parse','HEAD')).trim(),update.head)
  assert.equal(readFileSync(join(repo,'readme'),'utf8'),'进行中的本地编辑')
  await assert.rejects(action(repo,update),/变化/)
  await run('branch','--track','其他','origin/main')
  await run('worktree','add','-q',join(dir,'linked'),'其他')
  await assert.rejects(action(repo,await request('其他')),/其他工作树/)
  await peer('push','origin','--delete',remote)
  await assert.rejects(action(repo,await request(name)),/远程分支不存在/)
  await run('update-ref','-d','refs/remotes/origin/'+remote)
  assert.equal((await branch(name)).upstreamMissing,true)
  await run('branch','--unset-upstream',name)
  await assert.rejects(action(repo,await request(name)),/尚未跟踪/)
})

test('已分叉的分支同时显示领先和落后数量，分支更新不自动合并', async () => {
  const {repo,peer,run,branch,request}=await fixture()
  await run('commit','--allow-empty','-qm','本地独立改动')
  await peer('commit','--allow-empty','-qm','远程独立改动')
  await peer('push','origin','main')
  const update=await request()
  await assert.rejects(action(repo,update),/分叉/)
  const b=await branch('main')
  assert.deepEqual([b.ahead,b.behind,b.hash],[1,1,update.hash])
})

test('快进不能覆盖未跟踪、忽略或已暂存文件', async () => {
  const {dir,repo,peer,run,request}=await fixture()
  const update=await request()
  writeFileSync(join(dir,'local.txt'),'远程内容')
  await peer('add','local.txt')
  await peer('commit','-qm','增加同名文件')
  await peer('push','origin','main')
  const local=join(repo,'local.txt')
  writeFileSync(local,'本地内容')
  await assert.rejects(action(repo,update),/覆盖本地文件/)
  assert.equal(readFileSync(local,'utf8'),'本地内容')
  writeFileSync(join(repo,'.git','info','exclude'),'local.txt\n')
  await assert.rejects(action(repo,update),/覆盖本地文件/)
  assert.equal(readFileSync(local,'utf8'),'本地内容')
  unlinkSync(local)
  writeFileSync(join(repo,'readme'),'已暂存内容')
  await run('add','readme')
  await assert.rejects(action(repo,update),/未提交/)
  assert.equal(await run('show',':readme'),'已暂存内容')
  assert.equal((await run('rev-parse','HEAD')).trim(),update.head)
})
