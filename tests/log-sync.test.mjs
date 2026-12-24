import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const chromium=await import('playwright').then(m=>m.chromium).catch(()=>null)

test('日志显示待拉取和未推送数，拉取远程分支与本地刷新分开，确认更新才快进', {
  skip:!chromium && '需要 Playwright 和 Chrome', timeout:120000
},async t=>{
  const temp=realpathSync.native(mkdtempSync(join(tmpdir(),'openidea-log-sync-')))
  t.after(()=>rmSync(temp,{recursive:true,force:true,maxRetries:3}))
  // 服务会在导入 git.mjs 时记录环境。插件和两个副本都只允许访问本地文件。
  const original=process.env
  process.env={
    ...Object.fromEntries(Object.entries(original).filter(([key])=>!/^GIT_/i.test(key))),
    GIT_CONFIG_GLOBAL:join(temp,'empty'),GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',
    GIT_AUTHOR_NAME:'测试',GIT_AUTHOR_EMAIL:'test@example.invalid',
    GIT_COMMITTER_NAME:'测试',GIT_COMMITTER_EMAIL:'test@example.invalid'
  }
  t.after(()=>{process.env=original})
  const {createPlugin}=await import('../plugins/openidea-git/server.mjs')
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true}).trim()
  const remote=join(temp,'remote.git'), sender=join(temp,'sender'), local=join(temp,'local')
  git(temp,'init','-q','--bare','-b','main',remote)
  git(temp,'init','-q','-b','main',sender)
  git(sender,'remote','add','origin',remote)
  const publish=message=>{
    writeFileSync(join(sender,'说明.txt'),message+'\n')
    git(sender,'add','说明.txt')
    git(sender,'commit','-qm',message)
    git(sender,'push','-q','origin','main')
    return git(sender,'rev-parse','HEAD')
  }
  const base=publish('初始记录')
  git(temp,'clone','-q',remote,local)
  const first=publish('新增远程记录')
  const ref=name=>git(local,'rev-parse',name)
  assert.equal(ref('origin/main'),base)

  const pending=new Map(), actions=[], errors=[]
  const handler=createPlugin(reply=>{
    pending.get(reply.id)(reply)
    pending.delete(reply.id)
  },async()=>({selected:local,projects:[{path:local,name:'本地副本'}]}))
  const rpc=message=>new Promise(resolve=>{
    if(message.params?.name==='git_action')actions.push(message.params.arguments.data.kind)
    pending.set(message.id,resolve)
    handler(message)
  })
  const {result:{resources}}=await rpc({method:'resources/list',id:-1})
  const {result:{contents}}=await rpc({method:'resources/read',id:-2,params:{uri:resources[0].uri}})
  const browser=await chromium.launch({channel:'chrome',headless:true})
  try {
    const page=await browser.newPage({viewport:{width:1550,height:760}})
    page.setDefaultTimeout(20000)
    page.on('pageerror',e=>errors.push(e.message))
    await page.exposeFunction('rpc',rpc)
    await page.route('https://panel.invalid/',route=>route.fulfill({
      contentType:'text/html',
      body:'<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts allow-forms"></iframe>'
    }))
    await page.goto('https://panel.invalid/')
    await page.evaluate(html=>{
      const frame=document.querySelector('iframe')
      window.addEventListener('message',async ({source,data})=>{
        if(source!==frame.contentWindow||!data.id)return
        const reply=data.method==='ui/initialize'
          ? {jsonrpc:'2.0',id:data.id,result:{hostContext:{}}}
          : await window.rpc(data)
        source.postMessage(reply,'*')
      })
      frame.srcdoc=html
    },contents[0].text)
    const el=selector=>page.frameLocator('iframe').locator(selector)
    const top=el('#top [data-do="update-branch"]')
    const pull=el('#references .gt-pull[data-ref="refs/heads/main"]')
    const fetch=el('#references [data-do="fetch"]')
    const refresh=el('#references [data-do="refresh"]')
    const newBranch=el('[data-do="log-ref"][data-ref="refs/remotes/origin/新分支"]')
    const menu=el('#branch-menu [data-do="update-branch"]')
    const modal=el('#modal[open]')
    const ready=()=>el('body[data-tab="history"]:not(.busy) #commit-info strong').waitFor()
    const behind=async n=>{
      await pull.filter({hasText:'↙'+n}).waitFor()
      await top.filter({hasText:'↙'+n}).waitFor()
      await ready()
    }
    const cancel=async button=>{
      await button.click()
      await modal.locator('[data-do="cancel"]').click()
      await ready()
      assert.equal(ref('HEAD'),base)
      assert.ok(!actions.includes('updateBranch'))
    }
    const rightClick=async ref=>{
      await el('[data-do="log-ref"][data-ref="'+ref+'"]').click({button:'right'})
      await menu.waitFor()
      assert.match(await menu.innerText(),/更新分支/)
    }

    await behind(1)
    assert.match(await fetch.getAttribute('aria-label'),/拉取远程分支/)
    assert.ok(await refresh.isVisible())
    assert.equal(ref('origin/main'),first)
    assert.equal(ref('HEAD'),base)
    await cancel(pull)
    await cancel(top)
    await rightClick('refs/remotes/origin/main')
    await cancel(menu)

    const latest=publish('第二次远程更新')
    git(sender,'push','-q','origin','HEAD:refs/heads/新分支')
    assert.equal(await newBranch.count(),0)
    await fetch.click()
    await behind(2)
    assert.ok(await newBranch.isVisible())
    assert.equal(ref('origin/新分支'),latest)
    assert.equal(ref('origin/main'),latest)
    assert.equal(ref('HEAD'),base)
    assert.equal(await el('#commit-info strong').innerText(),'初始记录')
    await rightClick('refs/heads/main')
    await menu.click()
    assert.match(await modal.innerText(),/origin\/main/)
    await modal.locator('#ok').click()
    await ready()
    assert.equal(git(local,'branch','--show-current'),'main')
    assert.equal(ref('HEAD'),latest)
    assert.equal(git(local,'status','--porcelain'),'')
    assert.equal(await el('#list .subject').first().innerText(),'第二次远程更新')
    assert.equal(await el('#commit-info strong').innerText(),'第二次远程更新')
    assert.equal(await pull.count(),0)
    assert.equal(await top.count(),0)
    assert.equal(actions.filter(kind=>kind==='updateBranch').length,1)

    writeFileSync(join(local,'说明.txt'),'仅保留在本地的提交\n')
    git(local,'commit','-qam','新增本地修改')
    const priorActions=actions.slice()
    await refresh.click()
    await ready()
    assert.equal(await el('#references .gt-ahead').innerText(),'↗1')
    assert.equal(await el('#top .gt-ahead').innerText(),'↗1')
    assert.equal(await top.count(),0)
    assert.equal(await pull.count(),0)
    assert.deepEqual(actions,priorActions,'刷新本地状态不得执行获取或推送')
    assert.equal(git(remote,'rev-parse','refs/heads/main'),latest)
    assert.notEqual(ref('HEAD'),latest)
    assert.equal(ref('origin/main'),latest)
    assert.deepEqual(errors,[])
  } finally {
    await browser.close()
  }
})
