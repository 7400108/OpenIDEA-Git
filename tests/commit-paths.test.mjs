import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The Git wrapper takes an environment snapshot at import time.
const tmp = mkdtempSync(join(tmpdir(), 'openidea-commit-'))
after(() => rmSync(tmp, {recursive:true, force:true, maxRetries:3}))
const original = process.env
process.env = {
  ...Object.fromEntries(Object.entries(original).filter(([key]) => !/^GIT_/i.test(key))),
  GIT_CONFIG_GLOBAL: join(tmp,'empty'), GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file',
  GIT_AUTHOR_NAME:'测试', GIT_COMMITTER_NAME:'测试',
  GIT_AUTHOR_EMAIL:'test@example.invalid', GIT_COMMITTER_EMAIL:'test@example.invalid'
}
const { git } = await import('../plugins/openidea-git/lib/git.mjs')
const { commitPaths } = await import('../plugins/openidea-git/lib/commit-paths.mjs')
process.env = original

async function fixture() {
  const root = mkdtempSync(join(tmp,'repo-'))
  const run = (...args) => git(root, args)
  await run('init','-q','-b','main')
  mkdirSync(join(root,'目录'))
  const write = (path,text) => writeFileSync(join(root,path),text+'\n')
  return {root,run,write}
}

test('从空仓库开始直接提交，支持字面路径和未跟踪文件', async () => {
  const {root,run,write} = await fixture()
  const name = '--文件 [1].txt'
  write(name,'本次提交')
  write('--文件 1.txt','保留在工作区')
  const {hash} = await commitPaths(root, {head:'',paths:[name],message:'初始化指定文件'})
  assert.equal((await run('rev-parse','HEAD')).trim(),hash)
  assert.equal(await run('ls-tree','-z','--name-only','HEAD'),name+'\0')
  assert.equal(await run('status','--porcelain','-z'),'?? --文件 1.txt\0')
})

test('直接提交文件夹完整内容，保留其他文件的暂存和工作区版本', async () => {
  const {root,run,write} = await fixture()
  const selected='目录/修改.txt', outside='目录外.txt'
  for (const file of [selected,outside,'目录/删除.txt','目录/旧.txt']) write(file,file)
  await run('add','--all')
  await run('commit','-qm','初始内容')
  const head=(await run('rev-parse','HEAD')).trim()
  write(selected,'已暂存的部分')
  write(outside,'外部已暂存')
  await run('add',selected,outside)
  write(selected,'最终内容')
  write(outside,'外部未暂存')
  write('目录/新文件.txt','未跟踪的内容')
  await run('mv','目录/旧.txt','目录/改名.txt')
  await run('rm','-q','目录/删除.txt')
  const paths=[selected,'目录/新文件.txt','目录/旧.txt','目录/改名.txt','目录/删除.txt']
  const {hash}=await commitPaths(root,{head,paths,message:'提交修改、改名和新增文件'})
  assert.equal((await run('rev-parse','HEAD^')).trim(),head)
  assert.equal(await run('show',hash+':'+selected),'最终内容\n')
  assert.equal(await run('show',hash+':目录/新文件.txt'),'未跟踪的内容\n')
  assert.equal(await run('show',hash+':目录/改名.txt'),'目录/旧.txt\n')
  assert.equal(await run('show',hash+':'+outside),outside+'\n')
  assert.equal(await run('show',':'+outside),'外部已暂存\n')
  assert.equal(readFileSync(join(root,outside),'utf8'),'外部未暂存\n')
  assert.equal(await run('status','--porcelain','-z'),'MM '+outside+'\0')
  assert.equal(await run('ls-files','--','目录/删除.txt','目录/旧.txt'),'')
})

test('右键直接提交已加入版本控制但未暂存的新文件，其他新增意图不随之提交', async () => {
  const {root,run,write} = await fixture()
  await run('commit','--allow-empty','-qm','初始化新增文件测试')
  const head=(await run('rev-parse','HEAD')).trim()
  const file='目录/新文件.txt', other='目录/保留.txt'
  write(file,'新内容')
  write(other,'仍未暂存')
  await run('add','-N','--',file,other)
  const {hash}=await commitPaths(root,{head,paths:[file],message:'直接提交新增文件'})
  assert.equal(await run('show',hash+':'+file),'新内容\n')
  assert.equal(await run('ls-tree','-rz','--name-only',hash),file+'\0')
  assert.equal(await run('status','--porcelain','-z'),' A '+other+'\0')
})

test('先暂存新增再从磁盘删除时整次拒绝，保留只存在于索引中的内容', async () => {
  const {root,run,write} = await fixture()
  write('目录/新增','仅暂存区保留')
  await run('add','目录/新增')
  unlinkSync(join(root,'目录/新增'))
  assert.equal(existsSync(join(root,'目录/新增')),false)
  write('目录/其他','允许提交')
  const data={head:'',paths:['目录/新增','目录/其他'],message:'提交目录'}
  await assert.rejects(commitPaths(root,data),/核对暂存内容/)
  assert.equal(await run('show',':目录/新增'),'仅暂存区保留\n')
  assert.equal(await run('ls-files','-z'),'目录/新增\0')
  assert.equal(await run('rev-list','--all'),'')
})

test('工作区文件改回 HEAD 时不能悄悄丢弃暂存版本', async () => {
  const {root,run,write} = await fixture()
  write('目录/修改','首次内容')
  await run('add','目录/修改')
  await run('commit','-qm','建立初始内容')
  const head=(await run('rev-parse','HEAD')).trim()
  write('目录/修改','仅暂存的独立版本')
  await run('add','目录/修改')
  write('目录/修改','首次内容')
  write('目录/新','本次新增')
  const data={head,paths:['目录/修改','目录/新'],message:'提交两个文件'}
  await assert.rejects(commitPaths(root,data),/核对暂存内容/)
  assert.equal(await run('show',':目录/修改'),'仅暂存的独立版本\n')
  assert.equal((await run('rev-parse','HEAD')).trim(),head)
  assert.equal(await run('ls-files','-z'),'目录/修改\0')
})

test('提交钩子失败和已有索引锁都不能改动原始暂存状态', async () => {
  const {root,run,write} = await fixture()
  write('目录/新','已暂存')
  await run('add','目录/新')
  write('目录/新','未暂存')
  write('目录/其他','其他文件')
  const data={head:'',paths:['目录/新','目录/其他'],message:'尝试提交'}
  const lock=join(root,'.git/index.lock')
  const before=readFileSync(join(root,'.git/index'))
  writeFileSync(lock,'其他操作持有')
  await assert.rejects(commitPaths(root,data),/已锁定/)
  assert.equal(readFileSync(lock,'utf8'),'其他操作持有')
  rmSync(lock)
  const hook=join(root,'.git/hooks/pre-commit')
  writeFileSync(hook,'#!/bin/sh\necho rejected-by-hook >&2\nexit 1\n',{mode:0o755})
  await assert.rejects(commitPaths(root,data),/rejected-by-hook/)
  assert.equal(existsSync(lock),false)
  assert.deepEqual(readFileSync(join(root,'.git/index')),before)
  assert.equal(await run('rev-list','--all'),'')
  assert.equal(readFileSync(join(root,'目录/新'),'utf8'),'未暂存\n')
})

test('关联工作树使用独立索引，原工作树的暂存内容不变', async () => {
  const {root,run,write} = await fixture()
  await run('commit','--allow-empty','-qm','初始化')
  const head=(await run('rev-parse','HEAD')).trim()
  const other=join(tmp,'linked')
  await run('worktree','add','-q','-b','codex/分支',other)
  write('原仓库','已暂存')
  await run('add','原仓库')
  const before=readFileSync(join(root,'.git/index'))
  writeFileSync(join(other,'新文件'),'内容')
  const {hash}=await commitPaths(other,{head,paths:['新文件'],message:'更新关联工作树'})
  assert.equal((await git(other,['rev-parse','HEAD'])).trim(),hash)
  assert.equal((await run('rev-parse','HEAD')).trim(),head)
  assert.deepEqual(readFileSync(join(root,'.git/index')),before)
  assert.equal(await git(other,['status','--porcelain']),'')
})
