import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {projectReader} from '../plugins/openidea-git/lib/projects.mjs'

// Playwright is only used by this development test. No host or web service is needed.
const chromium=await import('playwright').then(m=>m.chromium).catch(()=>null)
test('Git 面板的日志、提交更改、目录操作、贮藏与差异快捷键', {
  skip:!chromium && '需要 Playwright 和 Chrome', timeout:300000
},async t=>{
  const tmp=mkdtempSync(join(resolve(tmpdir()),'openidea-panel-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true,maxRetries:3}))
  const cwd=join(realpathSync.native(tmp),'test')
  // git.mjs snapshots the environment on import. Isolate plugin writes as well as fixture setup.
  const original=process.env
  const env={
    ...Object.fromEntries(Object.entries(original).filter(([k])=>!/^GIT_/i.test(k))),
    GIT_CONFIG_GLOBAL:join(tmp,'empty'),GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',
    GIT_AUTHOR_NAME:'测试',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_NAME:'测试',GIT_COMMITTER_EMAIL:'test@example.invalid'
  }
  process.env=env
  t.after(()=>{process.env=original})
  const {createPlugin}=await import('../plugins/openidea-git/server.mjs')
  const git=(...args)=>execFileSync('git',args,{cwd,env,encoding:'utf8',windowsHide:true})
  for(const folder of ['src','styles'])mkdirSync(join(cwd,folder),{recursive:true})
  const write=(file,s)=>writeFileSync(join(cwd,file),s+'\n')
  git('init','-q','-b','main')
  git('config','--local','core.autocrlf','false')
  write('src/a.js','const n=1')
  write('styles/a.css','body{}')
  git('add','--all')
  git('commit','-qm','初始版本')
  const initial=git('rev-parse','HEAD').trim()
  git('remote','add','origin','.')
  git('update-ref','refs/remotes/origin/main','HEAD')
  git('update-ref','refs/remotes/origin/codex/功能','HEAD')
  git('branch','--set-upstream-to=origin/main','main')
  git('switch','-q','-c','codex/筛选')
  write('src/a.js','const n=2')
  git('commit','-qam','调整默认值')
  const branch=()=>git('branch','--show-current').trim()
  assert.equal(git('status','--porcelain'),'')
  writeFileSync(join(tmp,'.codex-global-state.json'),JSON.stringify({
    'selected-project':{type:'local',projectId:'a'},'local-projects':{a:{name:'test',rootPaths:[cwd]}}
  }))
  const pending=new Map(), writes=[], diffReads=[]
  const handler=createPlugin(reply=>{
    pending.get(reply.id)(reply)
    pending.delete(reply.id)
  },projectReader(tmp))
  const rpc=msg=>new Promise(ok=>{
    if(msg.params?.name==='git_action')writes.push(msg.params.arguments.data.kind)
    const args=msg.params?.arguments
    if(msg.params?.name==='git_read'&&['diff','stashDiff'].includes(args.op))diffReads.push(args.data.path)
    pending.set(msg.id,ok)
    handler(msg)
  })
  const {result:{resources}}=await rpc({method:'resources/list',id:-1})
  const {result:{contents}}=await rpc({method:'resources/read',params:{uri:resources[0].uri},id:-2})
  const browser=await chromium.launch({channel:'chrome',headless:true})
  try {
    const page=await browser.newPage({viewport:{width:1550,height:720}})
    await page.addInitScript(()=>Object.defineProperty(navigator,'platform',{value:'MacIntel'}))
    page.setDefaultTimeout(20000)
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.exposeFunction('rpc',rpc)
    await page.route('https://panel.invalid/',route=>route.fulfill({
      contentType:'text/html',
      body:'<style>body{margin:0}iframe{border:none;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts allow-forms"></iframe>'
    }))
    await page.goto('https://panel.invalid/')
    await page.evaluate(text=>{
      const frame=document.querySelector('iframe')
      window.opened=[]
      window.sources=[]
      window.hostFiles=true
      window.addEventListener('message',async ({source,data})=>{
        if(source!==frame.contentWindow||!data.id)return
        const response={jsonrpc:'2.0',id:data.id,result:{}}
        if(data.method==='ui/initialize'){
          response.result={hostContext:{},hostCapabilities:window.hostFiles?{experimental:{'openai/files':{}}}:{}}
        }else if(data.method==='openai/files/open'){
          window.opened.push(data.params)
        }else{
          const args=data.params?.arguments
          if(data.params?.name==='git_read'&&args?.op==='source'){
            window.sources.push({path:args.data.path,hash:args.data.hash||''})
          }
          source.postMessage(await window.rpc(data),'*')
          return
        }
        source.postMessage(response,'*')
      })
      frame.srcdoc=text
    },contents[0].text)
    const el=s=>page.frameLocator('iframe').locator(s)
    const idle=()=>el('body:not(.busy)').waitFor()
    const ready=()=>el('body:not(.busy) main .df-code').waitFor()
    const noPreview=async action=>{
      const reads=action?diffReads.length:0
      if(action)await action()
      await el('body:not(.busy) main #diff').getByText('选择文件以预览其更改').waitFor()
      assert.equal(await el('#diff .df-code,#diff .diff-tools,#full-diff[open]').count(),0)
      assert.equal(await el(':is([data-do=file],[data-do=detail-file]):is(.active,[aria-pressed=true])').count(),0)
      assert.equal(diffReads.length,reads,'未选择文件时无需读取差异')
    }
    const sourceButton=el('#diff [data-do="open-source"]')
    let requests=0
    const openSource=async (path,full,hash=initial)=>{
      const scope=full?'#full-diff[open]':'main'
      for(const via of ['F4','button']){
        await el('body:not(.busy) '+scope+' .df-code').waitFor()
        if(via==='F4'){
          await sourceButton.focus()
          await page.keyboard.press('F4')
        }else await sourceButton.click()
        await page.waitForFunction(n=>window.opened.length>=n,++requests)
        await el('body:not(.busy) '+scope+' .df-code').waitFor()
        assert.equal(await el('#full-diff').evaluate(d=>d.open),full)
        const {opened,sources}=await page.evaluate(()=>({opened:window.opened,sources:window.sources}))
        assert.equal(opened.length,requests)
        assert.deepEqual(opened.at(-1),{path:join(cwd,path)})
        assert.deepEqual(sources.at(-1),{path,hash})
      }
    }
    const main=el('[data-do="log-ref"][data-ref="refs/heads/main"]')
    const menu=el('#branch-menu')
    const checkout=menu.locator('button[data-do="checkout-ref"]')
    const openMenu=async (leaf,firstItem=checkout)=>{
      await leaf.scrollIntoViewIfNeeded()
      const row=await leaf.boundingBox()
      const point={x:row.x+row.width/2,y:row.y+row.height/2}
      await leaf.click({button:'right'})
      await firstItem.waitFor()
      const box=await menu.boundingBox()
      const view=page.viewportSize()
      assert.ok(box.x>=0 && box.y>=0 && box.x+box.width<=view.width+1 && box.y+box.height<=view.height+1,
        '菜单应完整显示在窗口内')
      assert.ok(point.x>=box.x-16 && point.x<=box.x+box.width+16 && point.y>=box.y-16 && point.y<=box.y+box.height+16,
        '菜单应紧邻右键位置')
      assert.equal(await el('#modal').isVisible(),false)
    }
    const dismissMenu=async()=>{
      await page.keyboard.press('Escape')
      await menu.waitFor({state:'hidden'})
    }
    const checkTabs=async()=>{
      const tabs=el('#tabs button')
      assert.deepEqual(await tabs.evaluateAll(items=>items.map(b=>b.dataset.do)),['changes','stashes','history'])
      assert.deepEqual((await tabs.allTextContents()).map(s=>s.replace(/[\s\d]/g,'')),['本地更改','贮藏','日志'])
      assert.equal(await el('body').getAttribute('data-tab'),'history')
      assert.equal(await el('[data-do="shelves"],[data-do="console"],[data-do="worktrees"],[data-do="branches"]').count(),0)
      assert.ok(await el('#top [data-do="switch-branch"]').isVisible())
    }
    await noPreview()
    await checkTabs()
    assert.equal(await el('#commit-info strong').textContent(),'调整默认值')
    const firstFile=el('#file-tree [data-do="detail-file"]').first()
    await firstFile.click()
    await ready()
    assert.deepEqual(diffReads,['src/a.js'])
    await noPreview(()=>el('[data-do=log]').filter({hasText:'初始版本'}).click())
    assert.equal(await el('#commit-info strong').textContent(),'初始版本')
    for(const ref of ['heads/main','remotes/origin/main']){
      const leaf=el('[data-do="log-ref"][data-ref="refs/'+ref+'"]')
      await noPreview(()=>leaf.click())
      assert.equal(await leaf.getAttribute('aria-pressed'),'true')
      assert.equal(await el('#commit-info strong').textContent(),'初始版本')
      assert.equal(branch(),'codex/筛选')
    }
    const folder=el('#file-tree details[data-path="test/styles"]')
    const css=folder.locator('[data-do="detail-file"]')
    await css.click()
    await ready()
    await el('main .diff-body.df-wrap').waitFor()
    await noPreview(()=>folder.locator('>summary').click())
    assert.equal(await css.isVisible(),false)
    await firstFile.dblclick()
    await el('#full-diff[open] .df-split').waitFor()
    assert.equal(await el('#full-diff .diff-body.df-wrap').count(),0)
    await page.keyboard.press('Escape')
    await ready()
    await el('main .diff-body.df-wrap').waitFor()
    assert.equal(await folder.evaluate(node=>node.open),false)
    await el('[data-do="files-open"]').click()
    await css.waitFor()
    // Dispatch a synthetic Alt+F4 to check cancellation without actually closing the browser.
    const passthrough=await sourceButton.evaluate(button=>button.dispatchEvent(new KeyboardEvent('keydown',{
      key:'F4',code:'F4',altKey:true,bubbles:true,cancelable:true
    })))
    assert.equal(passthrough,true)
    await openSource('src/a.js',false)
    assert.match(await el('.key-tips').innerText(),/⌘D/)
    assert.equal(await el('#diff [data-do=zoom-diff]').getAttribute('aria-keyshortcuts'),'Meta+D')
    await page.keyboard.press('Meta+d')
    await el('#full-diff[open] .df-split').waitFor()
    await el('#full-diff [data-do="wrap"]').click()
    await el('#full-diff .diff-body.df-wrap').waitFor()
    await el('#full-diff [data-do="next-file"]').click()
    await el('#full-diff .df-code').waitFor()
    assert.equal(await el('#full-diff [data-do="wrap"]').getAttribute('aria-pressed'),'true')
    assert.match(await el('#diff-title').textContent(),/a\.css/)
    await openSource('styles/a.css',true)
    await page.keyboard.press('Control+d')
    await ready()
    assert.equal(await el('#full-diff').isVisible(),false)
    assert.equal(await page.evaluate(()=>window.opened.length),4)
    await openMenu(main)
    await dismissMenu()
    assert.equal(branch(),'codex/筛选')
    await openMenu(el('[data-do="log-ref"][data-ref="refs/remotes/origin/main"]'))
    await checkout.click()
    assert.equal(await el('#modal[open] select[name="local"]').inputValue(),'main')
    await el('#modal [data-do="cancel"]').click()
    await ready()
    await openMenu(el('[data-do="log-ref"][data-ref="refs/remotes/origin/codex/功能"]'))
    await checkout.click()
    assert.equal(await el('#modal[open] input[name="name"]').inputValue(),'codex/功能')
    await el('#modal [data-do="cancel"]').click()
    await ready()
    assert.equal(branch(),'codex/筛选')
    await openMenu(main)
    await checkout.click()
    await el('#modal[open] [data-do="cancel"]').click()
    await ready()
    assert.equal(branch(),'codex/筛选')
    await openMenu(main)
    await checkout.click()
    await el('#modal[open] #ok').click()
    await idle()
    assert.equal(branch(),'main')
    assert.match(await main.textContent(),/当前/)
    assert.equal(await el('#commit-info strong').textContent(),'初始版本')
    await checkTabs()

    await page.setViewportSize({width:470,height:700})
    const drawer=el('#tools [data-do="ref-drawer"]')
    await drawer.click()
    await openMenu(el('[data-do="log-ref"][data-ref="refs/heads/codex/筛选"]'))
    await dismissMenu()
    assert.equal(branch(),'main')
    if(!await main.isVisible())await drawer.click()
    await main.click()
    await noPreview(()=>el('body:not(.busy) [data-do="log"]').first().click())
    await css.dblclick()
    await el('#full-diff[open] .df-split').waitFor()
    assert.match(await el('#diff-title').innerText(),/a\.css/)
    await page.keyboard.press('Escape')
    await ready()
    assert.equal(await css.getAttribute('aria-pressed'),'true')
    assert.equal(branch(),'main')
    assert.equal(git('status','--porcelain'),'')
    await page.setViewportSize({width:1280,height:720})

    write('src/a.js','const savedNumber=42')
    write('src/草稿.txt','未跟踪的草稿')
    git('stash','push','-q','-u','-m','暂存草稿与代码')
    const stashHash=git('rev-parse','refs/stash').trim()
    write('styles/a.css','body{color:blue}')
    git('stash','push','-q','-m','暂存配色')
    const stashes=git('stash','list','--format=%H')
    write('src/a.js','const localNumber=3')
    write('styles/a.css','body{color:red}')
    await el('#top [data-do="refresh"]').click()
    await idle()
    const tab=async key=>{
      await el('#tabs [data-do="'+key+'"]').click()
      await el('body[data-tab="'+key+'"]:not(.busy)').waitFor()
    }
    const finish=async (confirm=true)=>{
      await el(confirm?'#modal[open] #ok':'#modal[open] [data-do="cancel"]').click()
      await el('body:not(.busy) #modal:not([open])').waitFor({state:'attached'})
    }
    await t.test('查看指定贮藏的源码和未跟踪文件，保留贮藏和当前工作区',async()=>{
      const before=git('diff')
      const actionCount=writes.length
      await noPreview(()=>tab('stashes'))
      const records=el('[data-do="stash-detail"]')
      assert.equal(await records.count(),2)
      const file=name=>el('[data-do="detail-file"]').filter({hasText:name})
      await file('a.css').click()
      await ready()
      assert.match(await el('.df-code').textContent(),/blue/)
      await noPreview(()=>records.filter({hasText:'暂存草稿与代码'}).click())
      await file('a.js').click()
      await ready()
      assert.match(await el('.df-code').textContent(),/savedNumber/)
      await openSource('src/a.js',false,stashHash)
      await file('草稿.txt').dblclick()
      await el('#full-diff[open] .df-code').waitFor()
      assert.match(await el('#full-diff .df-code').textContent(),/未跟踪的草稿/)
      await page.keyboard.press('Escape')
      await ready()
      assert.equal(await el('[data-do="apply"],[data-do="stash"],[data-do="drop"],[data-do="pop"]').count(),0)
      assert.equal(writes.length,actionCount)
      assert.equal(git('stash','list','--format=%H'),stashes)
      assert.equal(git('diff'),before)
      assert.equal(git('status','--porcelain'),' M src/a.js\n M styles/a.css\n')
    })

    const runMenuAction=async (target,key,label)=>{
      const option=menu.locator('[data-do="'+key+'"]')
      await openMenu(target,option)
      assert.match(await option.textContent(),label)
      await option.click()
      await el('body:not(.busy), #modal[open]').first().waitFor()
      assert.equal(await el('#modal').isVisible(),false,key+' 不应弹出确认框')
    }
    await t.test('右键直接暂存和取消暂存，取消提交保留草稿，仅提交暂存区内容',async()=>{
      await noPreview(()=>tab('changes'))
      assert.equal(await el('#list input[type=checkbox], #list [data-do=one]').count(),0)
      const file=el('[data-do="file"]').filter({hasText:'a.js'})
      await file.click()
      await ready()
      assert.match(await el('.df-code').textContent(),/localNumber/)
      await openSource('src/a.js',false,'')
      const staged=()=>git('diff','--cached','--name-only')
      await runMenuAction(file,'add-paths',/^暂存/)
      assert.equal(staged(),'src/a.js\n')
      await runMenuAction(file,'unstage-paths',/取消暂存/)
      assert.equal(staged(),'')
      await runMenuAction(file,'add-paths',/^暂存/)
      assert.equal(staged(),'src/a.js\n')
      assert.equal(await el('#composer').count(),0)
      const input=el('#modal[open] [name="message"]')
      const commit=el('#tools [data-do="commit"]')
      const message='更新本地默认值'
      await page.setViewportSize({width:470,height:700})
      if(await el('#back').isVisible())await el('#back').click()
      await commit.click()
      await input.fill(message)
      const confirmation=await el('#modal[open] #prompt').textContent()
      assert.match(confirmation,/src\/a\.js/)
      assert.doesNotMatch(confirmation,/styles\/a\.css/)
      await el('#modal [data-do="cancel"]').click()
      await el('body:not(.busy) #modal:not([open])').waitFor({state:'attached'})
      assert.equal(git('rev-parse','HEAD').trim(),initial)
      assert.equal(staged(),'src/a.js\n')
      await page.setViewportSize({width:1280,height:720})
      assert.match(await commit.getAttribute('title'),/⌘↩/)
      await commit.press('Meta+Enter')
      assert.equal(await input.inputValue(),message)
      await input.press('Meta+Enter')
      await el('body:not(.busy) #modal:not([open])').waitFor({state:'attached'})
      assert.equal(git('log','-1','--format=%s').trim(),message)
      assert.equal(git('rev-parse','HEAD^').trim(),initial)
      assert.equal(git('show','HEAD:src/a.js'),'const localNumber=3\n')
      assert.equal(git('show','HEAD:styles/a.css'),'body{}\n')
      assert.equal(git('status','--porcelain'),' M styles/a.css\n')
      assert.equal(git('stash','list','--format=%H'),stashes)
      await noPreview(()=>tab('history'))
      assert.equal(await el('#commit-info strong').textContent(),message)
    })

    await page.evaluate(()=>new Promise(resolve=>{
      window.hostFiles=false
      const frame=document.querySelector('iframe')
      frame.addEventListener('load',()=>resolve(),{once:true})
      frame.srcdoc=frame.srcdoc
    }))
    await firstFile.click()
    await ready()
    await sourceButton.click()
    assert.equal(await el('#modal[open] input[readonly]').inputValue(),join(cwd,'src/a.js'))
    assert.equal(await page.evaluate(()=>window.opened.length),requests)
    await el('#modal [data-do="cancel"]').click()

    await t.test('右键分组或文件夹时隔离已跟踪和未跟踪文件，保留其他目录的暂存和工作区内容',async()=>{
      const read=path=>readFileSync(join(cwd,path),'utf8')
      const outside=()=>{
        assert.equal(git('show',':styles/a.css'),'body{color:red}\n')
        assert.equal(read('styles/a.css'),'body{color:gold}\n')
        assert.equal(read('src-other/notes.txt'),'同名前缀目录\n')
        assert.equal(git('status','--porcelain','-uall','--','styles','src-other'),
          'MM styles/a.css\n?? src-other/notes.txt\n')
      }
      const tracked=el('[data-group="tracked"]')
      const untracked=el('[data-group="untracked"]')
      const title=group=>group.locator('[data-do="group"]')
      const srcFolder=group=>group.locator('.local-files details[data-path="src"] > summary')
      const choose=async (target,key,files,label)=>{
        const option=menu.locator('[data-do="'+key+'"]')
        await openMenu(target,option)
        if(label)assert.match(await option.textContent(),label)
        await option.click()
        const preview=await el('#modal[open] #prompt .preview').textContent()
        assert.deepEqual(preview.trim().split('\n').sort(),[...files].sort())
      }
      const folderAction=(key,files)=>choose(srcFolder(tracked),key,files)
      const search=async value=>{
        await el('#local-search').fill(value)
        await idle()
      }
      const message=el('#modal[open] [name="message"]')
      const before=git('rev-parse','HEAD')
      git('add','--','styles/a.css')
      write('styles/a.css','body{color:gold}')
      mkdirSync(join(cwd,'src-other'))
      write('src-other/notes.txt','同名前缀目录')
      mkdirSync(join(cwd,'src','lib'))
      write('src/a.js','const first=4')
      write('src/lib/b.js','const b=5')
      await tab('changes')
      assert.deepEqual(await el('#list [data-do=group]').evaluateAll(rows=>rows.map(r=>r.closest('[data-group]').dataset.group)),['tracked','untracked'])
      assert.match(await title(tracked).textContent(),/更改\s*2/)
      assert.match(await title(untracked).textContent(),/未跟踪的文件\s*2/)
      assert.equal(await el('[data-do=batch]').count(),0)
      assert.doesNotMatch(await el('#list').textContent(),/暂存全部|取消全部暂存|暂存筛选项|取消筛选项暂存/)
      const partial=tracked.locator('[data-do=file]').filter({hasText:'a.css'})
      assert.equal(await partial.count(),1)
      assert.equal(await el('#list input[type=checkbox], #list [data-do=one]').count(),0)
      await partial.click()
      await ready()
      assert.match(await el('.df-code').textContent(),/gold/)
      await el('#diff-side').selectOption('index')
      await ready()
      assert.match(await el('.df-code').textContent(),/red/)
      assert.doesNotMatch(await el('.df-code').textContent(),/gold/)
      await el('#diff-side').selectOption('work')
      await ready()
      assert.match(await el('.df-code').textContent(),/gold/)

      const add=menu.locator('[data-do=add-paths]')
      const track=menu.locator('[data-do=track-paths]')
      await openMenu(untracked.locator('.local-files details[data-path=""] > summary'),track)
      assert.match(await track.textContent(),/加入版本控制/)
      assert.match(await add.textContent(),/^暂存/)
      assert.equal(await menu.locator('[data-do=file-op-trash] kbd').innerText(),'⌫')
      await dismissMenu()

      // Mac keyboards send Backspace for the key marked Delete.
      const freshB=untracked.locator('[data-do=file]').filter({hasText:'b.js'})
      await el('#local-search').fill('b')
      await el('#local-search').press('Backspace')
      assert.equal(await el('#local-search').inputValue(),'')
      await freshB.press('Backspace')
      assert.equal(await el('#modal[open] .preview').innerText(),'src/lib/b.js')
      await el('#modal [data-do=cancel]').click()
      await idle()
      assert.equal(await freshB.count(),1)

      // Right-click the collapsed group. Tracking with a filter only registers b.js.
      await noPreview(()=>title(untracked).click())
      assert.equal(await untracked.locator('.local-files').isVisible(),false)
      await noPreview(()=>search('src/'))
      assert.equal(await untracked.locator('.local-files').isVisible(),false)
      const srcStatus=()=>git('status','--porcelain','-uall','--','src')
      const trackedB=tracked.locator('[data-do=file]').filter({hasText:'b.js'})
      await runMenuAction(title(untracked),'track-paths',/加入版本控制/)
      assert.equal(srcStatus(),' M src/a.js\n A src/lib/b.js\n')
      assert.equal(git('diff','--cached','--name-only'),'styles/a.css\n')
      assert.equal(await trackedB.count(),1)
      assert.equal(await untracked.locator('[data-do=file]').count(),0)
      await trackedB.click()
      await ready()
      assert.match(await el('.df-code').textContent(),/const b=5/)
      outside()

      // Untracking an intent-to-add file requires confirmation and keeps the worktree copy.
      const untrack=()=>choose(trackedB,'untrack-paths',['src/lib/b.js'],/回滚加入版本控制/)
      await untrack()
      await finish(false)
      assert.equal(srcStatus(),' M src/a.js\n A src/lib/b.js\n')
      await untrack()
      await finish()
      assert.equal(srcStatus(),' M src/a.js\n?? src/lib/b.js\n')
      assert.equal(read('src/lib/b.js'),'const b=5\n')
      if(!await freshB.isVisible())await title(untracked).click()
      await runMenuAction(freshB,'add-paths',/^暂存/)
      assert.equal(srcStatus(),' M src/a.js\nA  src/lib/b.js\n')
      assert.equal(git('show',':src/lib/b.js'),'const b=5\n')

      // Unstaging a new file must keep it in the tracked group, without changing styles.
      await openMenu(title(tracked),add)
      for(const key of ['commit-paths','add-paths','unstage-paths','stash-paths']){
        assert.ok(await menu.locator('[data-do="'+key+'"]').isVisible())
      }
      await dismissMenu()
      await runMenuAction(title(tracked),'unstage-paths',/取消暂存/)
      assert.equal(srcStatus(),' M src/a.js\n A src/lib/b.js\n')
      assert.equal(await trackedB.count(),1)
      assert.equal(git('diff','--cached','--name-only'),'styles/a.css\n')
      assert.equal(read('src/lib/b.js'),'const b=5\n')
      outside()
      await runMenuAction(title(tracked),'add-paths',/^暂存/)
      assert.equal(srcStatus(),'M  src/a.js\nA  src/lib/b.js\n')
      await untrack()
      await finish()
      assert.equal(srcStatus(),'M  src/a.js\n?? src/lib/b.js\n')
      assert.equal(read('src/lib/b.js'),'const b=5\n')
      await search('')
      if(!await untracked.locator('.local-files').isVisible())await title(untracked).click()
      await runMenuAction(srcFolder(untracked),'add-paths',/^暂存/)
      assert.equal(git('diff','--cached','--name-only','--','src'),'src/a.js\nsrc/lib/b.js\n')
      outside()

      const summary=srcFolder(tracked)
      await trackedB.click()
      await ready()
      await noPreview(()=>summary.click())
      assert.equal(await summary.evaluate(s=>s.parentElement.open),false)
      // A partial edit appears once. Committing tracked src must not include the new sibling.
      write('src/a.js','const finalValue=6')
      write('src/c.js','const c=7')
      await el('#top [data-do="refresh"]').click()
      await idle()
      assert.equal(await tracked.locator('[data-do=file]').filter({hasText:'a.js'}).count(),1)
      const committed=['src/a.js','src/lib/b.js']
      await folderAction('commit-paths',committed)
      await message.fill('取消这次目录提交')
      await finish(false)
      assert.equal(git('rev-parse','HEAD'),before)
      assert.equal(git('show',':src/a.js'),'const first=4\n')
      assert.equal(git('status','--porcelain','-uall','--','src'),'MM src/a.js\nA  src/lib/b.js\n?? src/c.js\n')
      await folderAction('commit-paths',committed)
      await message.fill('提交源代码目录')
      await finish()
      assert.equal(git('log','-1','--format=%s').trim(),'提交源代码目录')
      assert.equal(git('rev-parse','HEAD^'),before)
      assert.deepEqual(git('diff','--name-only','HEAD^','HEAD').trim().split('\n'),committed)
      assert.equal(git('show','HEAD:src/a.js'),'const finalValue=6\n')
      assert.equal(git('status','--porcelain','-uall','--','src'),'?? src/c.js\n')
      outside()

      write('src/a.js','const stageOnly=8')
      git('add','--','src/a.js')
      write('src/lib/b.js','const pending=9')
      await el('#top [data-do="refresh"]').click()
      await idle()
      const saved=['src/a.js','src/lib/b.js']
      await folderAction('stash-paths',saved)
      await message.fill('取消这次目录贮藏')
      await finish(false)
      assert.equal(git('stash','list','--format=%H'),stashes)
      assert.equal(git('status','--porcelain','-uall','--','src'),'M  src/a.js\n M src/lib/b.js\n?? src/c.js\n')
      await folderAction('stash-paths',saved)
      await message.fill('只保存源代码目录')
      await finish()
      assert.equal(await el('body').getAttribute('data-tab'),'changes')
      assert.equal(git('status','--porcelain','-uall','--','src'),'?? src/c.js\n')
      const latest=git('rev-parse','refs/stash')
      assert.equal(git('stash','list','--format=%H'),latest+stashes)
      assert.deepEqual(git('stash','show','--include-untracked','--name-only','stash@{0}').trim().split('\n'),saved)
      assert.equal(git('show','refs/stash^2:styles/a.css'),git('show','HEAD:styles/a.css'))
      outside()

      await tab('stashes')
      await noPreview(()=>el('[data-do="stash-detail"]').filter({hasText:'只保存源代码目录'}).click())
      const apply=el('#tools [data-do="apply-stash"]')
      await apply.click()
      await finish(false)
      assert.equal(git('status','--porcelain','-uall','--','src'),'?? src/c.js\n')
      await apply.click()
      await finish()
      assert.equal(read('src/a.js'),'const stageOnly=8\n')
      assert.equal(read('src/lib/b.js'),'const pending=9\n')
      assert.equal(read('src/c.js'),'const c=7\n')
      assert.equal(git('stash','list','--format=%H'),latest+stashes)
      outside()
    })
    await t.test('贮藏菜单操作右键所指记录，取消和弹出冲突均保留原记录',async()=>{
      const hashes=()=>git('stash','list','--format=%H')
      const latest=git('rev-parse','refs/stash')
      git('stash','push','-q','-u','-m','保存目录操作结果')
      const top=git('rev-parse','refs/stash')
      const record=name=>el('#list [data-do="stash-detail"]').filter({hasText:name})
      const choose=async (name,action,files,keyboard=false)=>{
        const row=record(name)
        const option=menu.locator('[data-do="'+action+'-stash"]')
        if(keyboard)await row.press('Shift+F10')
        else await openMenu(row,option)
        await option.waitFor()
        for(const [key,label] of [['pop','弹出并删除…'],['apply','弹出并保留…'],['drop','删除贮藏…']]){
          assert.equal((await menu.locator('[data-do="'+key+'-stash"]').textContent()).trim(),label)
        }
        await option.click()
        const preview=await el('#modal[open] #prompt .preview').textContent()
        assert.deepEqual(preview.trim().split('\n').sort(),[...files].sort())
      }
      const selectTop=async()=>{
        await noPreview(()=>record('保存目录操作结果').click())
      }
      await tab('stashes')
      const folderFiles=['src/a.js','src/lib/b.js']
      const count=writes.length
      for(const action of ['drop','pop','apply']){
        await selectTop()
        await choose('只保存源代码目录',action,folderFiles,action==='drop')
        await finish(false)
        assert.equal(writes.length,count)
        assert.equal(hashes(),top+latest+stashes)
        assert.equal(git('status','--porcelain'),'')
      }

      await selectTop()
      await choose('只保存源代码目录','drop',folderFiles)
      await finish()
      assert.equal(await el('body').getAttribute('data-tab'),'stashes')
      assert.equal(await record('只保存源代码目录').count(),0)
      assert.equal(hashes(),top+stashes)
      assert.equal(git('status','--porcelain'),'')

      await selectTop()
      await choose('暂存配色','apply',['styles/a.css'])
      await finish()
      assert.equal(await el('body').getAttribute('data-tab'),'changes')
      assert.equal(readFileSync(join(cwd,'styles/a.css'),'utf8'),'body{color:blue}\n')
      assert.equal(hashes(),top+stashes)
      git('restore','--','styles/a.css')
      await tab('stashes')
      await selectTop()
      await choose('暂存配色','pop',['styles/a.css'])
      await finish()
      assert.equal(await el('body').getAttribute('data-tab'),'changes')
      assert.equal(readFileSync(join(cwd,'styles/a.css'),'utf8'),'body{color:blue}\n')
      const remaining=top+stashHash+'\n'
      assert.equal(hashes(),remaining)

      // The first stash and the later directory commit changed the same line of a.js.
      await tab('stashes')
      await selectTop()
      await choose('暂存草稿与代码','pop',['src/a.js','src/草稿.txt'])
      await finish()
      assert.equal(git('status','--porcelain','--','src/a.js'),'UU src/a.js\n')
      assert.equal(hashes(),remaining)
    })
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
})
