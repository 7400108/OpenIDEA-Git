import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'

const chromium = await import('playwright').then(m=>m.chromium).catch(()=>null)

test('提交右键菜单使用实际点击的提交，支持分支、标签、回退取消和软重置', {
  skip:!chromium && '需要 Playwright 和 Chrome', timeout:180000
}, async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(),'openidea-context-')))
  assert.equal(dirname(root),realpathSync.native(tmpdir()))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}))
  const original = process.env
  process.env = {
    ...Object.fromEntries(Object.entries(original).filter(([key]) => !/^GIT_/i.test(key))),
    GIT_CONFIG_GLOBAL:join(root,'empty.gitconfig'), GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file',
    CODEX_HOME:join(root,'.git','codex'),
    GIT_AUTHOR_NAME:'测试', GIT_COMMITTER_NAME:'测试',
    GIT_AUTHOR_EMAIL:'test@example.invalid', GIT_COMMITTER_EMAIL:'test@example.invalid'
  }
  t.after(()=>{process.env=original})
  const {createPlugin} = await import('../plugins/openidea-git/server.mjs')
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true}).trim()
  git('init','-q','-b','main')
  const path=join(root,'说明.txt')
  const commit=text=>{
    writeFileSync(path,text+'\n')
    git('add','说明.txt')
    git('commit','-qm',text)
    return git('rev-parse','HEAD')
  }
  commit('最早的提交')
  const middle=commit('中间的提交')
  const tip=commit('当前的提交')

  const pending=new Map(), changes=[], errors=[]
  const plugin=createPlugin(reply=>{
    pending.get(reply.id)(reply)
    pending.delete(reply.id)
  }, async()=>({selected:root,projects:[{path:root,name:'上下文菜单'}]}))
  const rpc=request=>new Promise(resolve=>{
    if(request.params?.name==='git_action')changes.push(request.params.arguments.data)
    pending.set(request.id,resolve)
    plugin(request)
  })
  const {result:{resources}}=await rpc({method:'resources/list',id:-1})
  const {result:{contents}}=await rpc({method:'resources/read',id:-2,params:{uri:resources[0].uri}})
  const browser=await chromium.launch({channel:'chrome',headless:true})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1520,height:790},reducedMotion:'reduce',colorScheme:'dark'})
  page.setDefaultTimeout(20000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.exposeFunction('rpc',rpc)
  await page.route('https://panel.invalid/',route=>route.fulfill({
    contentType:'text/html',
    body:'<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts allow-forms"></iframe>'
  }))
  await page.goto('https://panel.invalid/')
  await page.evaluate(html=>{
    const frame=document.querySelector('iframe')
    window.addEventListener('message',async({source,data})=>{
      if(source!==frame.contentWindow||!data.id)return
      const reply=data.method==='ui/initialize'
        ?{jsonrpc:'2.0',id:data.id,result:{hostContext:{}}}
        :await window.rpc(data)
      source.postMessage(reply,'*')
    })
    frame.srcdoc=html
  },contents[0].text)

  const el=selector=>page.frameLocator('iframe').locator(selector)
  const ready=()=>el('body[data-tab=history]:not(.busy) #commit-info strong').waitFor()
  const modal=el('#modal[open]')
  const ref=full=>el('#ref-tree [data-do="log-ref"][data-ref="'+full+'"]')
  const open=async(row,action)=>{
    await row.click({button:'right'})
    await el('#branch-menu [data-do="'+action+'"]').click()
    await modal.waitFor()
  }
  const selectMiddle=async action=>{
    await ref('').click()
    await ready()
    assert.equal(await el('#commit-info strong').innerText(),'当前的提交')
    await open(el('#list [data-do=log] .subject').filter({hasText:'中间的提交'}),action)
  }
  const finish=async(confirm=true)=>{
    await modal.locator(confirm?'#ok':'[data-do=cancel]').click()
    await modal.waitFor({state:'hidden'})
    await ready()
  }
  await ready()
  // The system theme must not darken the panel, even when iframe storage is disabled.
  const background=()=>el('#diff').evaluate(node=>getComputedStyle(node).backgroundColor)
  const light=await background()
  assert.equal(light,'rgb(255, 255, 255)')
  await el('[data-do=theme]').click()
  assert.notEqual(await background(),light)
  await el('[data-do=theme]').click()
  assert.equal(await background(),light)
  const entries=el('#list [data-do=log]')
  const command=key=>el('#branch-menu [data-do="'+key+'"]')
  await entries.nth(1).click({modifiers:['Control']})
  assert.equal(await el('#list .multi-selected').count(),2)
  await open(entries.nth(1),'multi-revert')
  assert.match(await modal.innerText(),/当前的提交[\s\S]*中间的提交/)
  await finish(false)
  assert.equal(git('rev-parse','HEAD'),tip)
  await entries.nth(1).click({button:'right'})
  await command('multi-compare').click()
  await el('#commit-info [data-do=exit-compare]').waitFor()
  await el('#diff').getByText('选择文件以预览其更改').waitFor()
  await el('#file-tree [data-do=detail-file]').first().click()
  await el('#diff .df-code').waitFor()
  await el('#intro [data-do=files-close]').click()
  await el('#diff').getByText('选择文件以预览其更改').waitFor()
  assert.equal(await el('#file-tree .active').count(),0)
  await el('#commit-info [data-do=exit-compare]').click()
  await el('#diff').getByText('选择文件以预览其更改').waitFor()
  await entries.nth(0).click()
  await entries.nth(2).click({modifiers:['Shift']})
  assert.equal(await el('#list .multi-selected').count(),3)
  await entries.nth(0).click()
  await entries.nth(1).click({button:'right'})
  await command('extra-actions').click()
  await command('bookmark-commit').click()
  await entries.nth(1).locator('.bookmarked').waitFor()
  await ref('').click()
  await ready()
  assert.equal(await entries.nth(1).locator('.bookmarked').count(),1)
  await selectMiddle('new-tag')
  await modal.locator('input[name=name]').fill('版本一')
  await modal.locator('textarea[name=message]').fill('中间提交的说明')
  await finish()
  assert.equal(git('rev-parse','refs/tags/版本一^{commit}'),middle)
  assert.equal(git('cat-file','-t','refs/tags/版本一'),'tag')
  await open(ref('refs/tags/版本一'),'delete-tag')
  await finish()
  assert.equal(git('tag','--list','版本一'),'')
  await selectMiddle('new-branch')
  await modal.locator('input[name=name]').fill('codex/旧版本')
  assert.equal(await modal.locator('input[name=checkout]').isChecked(),false)
  await finish()
  assert.equal(git('rev-parse','refs/heads/codex/旧版本'),middle)
  assert.equal(git('branch','--show-current'),'main')
  await open(ref('refs/heads/codex/旧版本'),'delete-branch')
  await finish()
  assert.equal(git('branch','--list','codex/旧版本'),'')
  for(const action of ['revert-commit','reset-commit']){
    await selectMiddle(action)
    await finish(false)
    assert.equal(git('rev-parse','HEAD'),tip)
    assert.equal(git('status','--porcelain'),'')
  }
  assert.equal(changes.filter(c=>['resetCommit','revertCommit'].includes(c.kind)).length,0)
  await selectMiddle('reset-commit')
  const mode=modal.locator('select[name=mode]')
  assert.equal(await mode.inputValue(),'mixed')
  await mode.selectOption('soft')
  await finish()
  assert.equal(changes.find(c=>c.kind==='resetCommit')?.hash,middle)
  assert.equal(git('rev-parse','HEAD'),middle)
  assert.equal(git('branch','--show-current'),'main')
  assert.equal(git('diff','--name-only'),'')
  assert.equal(git('show',':说明.txt'),'当前的提交')
  assert.equal(readFileSync(path,'utf8'),'当前的提交\n')
  await el('nav [data-do=changes]').click()
  const idle=()=>el('body[data-tab=changes]:not(.busy) #list [data-do=file]').first().waitFor()
  await idle()
  const group=el('[data-group="list:需求一"]')
  const confirmList=async()=>{
    await modal.locator('#ok').click()
    await modal.waitFor({state:'hidden'})
    await idle()
  }
  await el('#tools [data-do=list-create]').click()
  await modal.locator('input[name=value]').fill('需求一')
  await confirmList()
  await open(el('[data-group=tracked] [data-do=file]'),'list-move')
  assert.equal(await modal.locator('select[name=value]').inputValue(),'需求一')
  await confirmList()
  assert.equal(await group.locator('[data-do=file]').count(),1)
  await open(group.locator('[data-do=group]'),'commit-paths')
  assert.match(await modal.innerText(),/说明.txt/)
  await modal.locator('[data-do=cancel]').click()
  await idle()
  await open(group.locator('[data-do=group]'),'list-delete')
  await confirmList()
  assert.equal(await el('[data-group=tracked] [data-do=file]').count(),1)
  assert.equal(git('rev-parse','HEAD'),middle)
  assert.equal(git('show',':说明.txt'),'当前的提交')
  assert.deepEqual(errors,[])
})
