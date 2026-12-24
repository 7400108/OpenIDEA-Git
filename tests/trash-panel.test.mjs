import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'

const chromium = await import('playwright').then(m=>m.chromium).catch(()=>null)

test('未跟踪项右键删除仅作用于确认过的单文件、目录或筛选后的分组', {
  skip:!chromium && '需要 Playwright 和 Chrome', timeout:150000
}, async t=>{
  const temp=realpathSync.native(mkdtempSync(join(tmpdir(),'openidea-trash-panel-')))
  assert.equal(dirname(temp),realpathSync.native(tmpdir()))
  t.after(()=>rmSync(temp,{recursive:true,force:true,maxRetries:3}))
  const root=join(temp,'repo'),bin=join(temp,'bin')
  mkdirSync(root)
  const original=process.env
  process.env={
    ...Object.fromEntries(Object.entries(original).filter(([key])=>!/^GIT_/i.test(key))),
    GIT_CONFIG_GLOBAL:join(temp,'empty'),GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',
    CODEX_HOME:join(temp,'codex'),GIT_AUTHOR_NAME:'测试',GIT_COMMITTER_NAME:'测试',
    GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_EMAIL:'test@example.invalid'
  }
  t.after(()=>{process.env=original})
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true}).trim()
  function write(path,text=path){
    mkdirSync(dirname(join(root,path)),{recursive:true})
    writeFileSync(join(root,path),text+'\n')
  }
  git('init','-q','-b','main')
  const tracked='src/保留.txt',ignored='src/忽略.cache'
  write('.gitignore','*.cache')
  write(tracked,'原文')
  git('add','.')
  git('commit','-qm','准备受版本控制的文件和忽略规则')
  write(tracked,'暂存内容')
  git('add',tracked)
  write(tracked,'本地改动')
  write(ignored)
  const single='src/临时 [1] & 2.txt'
  const folder=['src/临时.txt','src/sub/临时.txt']
  const filtered=['src-other/item.tmp','root.tmp']
  const kept='src-other/保留.txt'
  const untracked=[single,...folder,...filtered,kept]
  for(const path of untracked)write(path)
  const before=git('status','--porcelain','-uall')
  const index=git('write-tree')

  const {createPlugin}=await import('../plugins/openidea-git/server.mjs')
  const {buildHtml}=await import('../plugins/openidea-git/lib/html.mjs')
  const pending=new Map(),applied=[],errors=[]
  const plugin=createPlugin(reply=>{
    pending.get(reply.id)(reply)
    pending.delete(reply.id)
  }, async()=>({selected:root,projects:[{path:root,name:'临时仓库'}]}))
  let preview
  async function rpc(request){
    const action=request.params?.name==='git_action'?request.params.arguments.data:null
    // Exercise the real preview. Only emulate the OS recycle bin, outside this repository.
    if(action?.kind==='applyFile'){
      assert.equal(action.target,'trash')
      assert.deepEqual(action.paths,preview.paths)
      assert.equal(action.stamp,preview.stamp)
      for(const path of action.paths){
        assert.ok(untracked.includes(path))
        mkdirSync(dirname(join(bin,path)),{recursive:true})
        renameSync(join(root,path),join(bin,path))
      }
      applied.push(action.paths)
      return {jsonrpc:'2.0',id:request.id,result:{structuredContent:{count:action.paths.length}}}
    }
    if(action)assert.equal(action.kind,'previewFile')
    const reply=await new Promise(resolve=>{
      pending.set(request.id,resolve)
      plugin(request)
    })
    if(action){
      assert.equal(action.target,'trash')
      preview={paths:action.paths,stamp:reply.result.structuredContent?.stamp}
    }
    return reply
  }
  const browser=await chromium.launch({channel:'chrome',headless:true})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1280,height:720},reducedMotion:'reduce'})
  await page.addInitScript(()=>Object.defineProperty(navigator,'platform',{value:'Win32'}))
  page.setDefaultTimeout(15000)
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
        ?{jsonrpc:'2.0',id:data.id,result:{hostContext:{}}}:await window.rpc(data)
      source.postMessage(reply,'*')
    })
    frame.srcdoc=html
  },await buildHtml())
  const el=selector=>page.frameLocator('iframe').locator(selector)
  const idle=()=>el('body[data-tab=changes]:not(.busy) #local-search').waitFor()
  const group=el('[data-group=untracked]'),menu=el('#branch-menu')
  const command=menu.locator('[data-do=file-op-trash]')
  const modal=el('#modal[open]')
  async function recycle(row,paths,confirm,keyboard=false){
    const count=applied.length
    preview=undefined
    if(keyboard)await row.press('Delete')
    else{
      await row.click({button:'right'})
      await command.waitFor()
      assert.match(await command.innerText(),/删除|回收站/)
      await command.click()
    }
    await modal.waitFor()
    assert.match(await modal.innerText(),/回收站/)
    const listing=await modal.locator('.preview').innerText()
    assert.deepEqual(listing.trim().split('\n').sort(),[...paths].sort())
    assert.deepEqual([...preview.paths].sort(),[...paths].sort())
    assert.ok(preview.stamp)
    assert.equal(applied.length,count)
    await modal.locator(confirm?'#ok':'[data-do=cancel]').click()
    await modal.waitFor({state:'hidden'})
    await idle()
    assert.equal(applied.length,count+Number(confirm))
    for(const path of paths){
      assert.equal(existsSync(join(root,path)),!confirm)
      assert.equal(readFileSync(join(confirm?bin:root,path),'utf8'),path+'\n')
    }
  }
  await el('body[data-tab=history]:not(.busy) [data-do=log]').waitFor()
  await el('nav [data-do=changes]').click()
  await idle()
  for(const selector of ['[data-do=group]','details[data-path=src]>summary','[data-do=file]']){
    await el('[data-group=tracked] '+selector).click({button:'right'})
    await menu.waitFor()
    assert.equal(await command.count(),0)
    await page.keyboard.press('Escape')
    await menu.waitFor({state:'hidden'})
  }

  await group.locator('[data-do=group-menu]').click()
  await command.waitFor()
  await page.keyboard.press('Escape')
  await menu.waitFor({state:'hidden'})
  const heading=group.locator('[data-do=group]')
  await recycle(heading,untracked,false)
  assert.equal(git('status','--porcelain','-uall'),before)
  const one=group.locator('[data-do=file]').filter({hasText:'临时 [1] & 2.txt'})
  await one.focus()
  assert.equal(await one.evaluate(row=>row.dispatchEvent(new KeyboardEvent('keydown',{
    key:'Backspace',bubbles:true,cancelable:true
  }))),true,'Windows 上退格键不触发删除')
  await recycle(one,[single],false,true)
  await recycle(one,[single],true)
  assert.equal(await one.count(),0)
  const src=group.locator('details[data-path=src]>summary')
  await src.click()
  await recycle(src,folder,true)
  assert.equal(await src.count(),0)

  await el('#local-search').fill('.tmp')
  assert.equal(await group.locator('[data-do=file]').count(),filtered.length)
  await recycle(heading,filtered,true)
  assert.equal(await group.count(),0)
  await el('#local-search').fill('')
  assert.equal(await group.locator('[data-do=file]').count(),1)
  assert.equal(readFileSync(join(root,kept),'utf8'),kept+'\n')
  assert.equal(readFileSync(join(root,ignored),'utf8'),ignored+'\n')
  assert.equal(readFileSync(join(root,tracked),'utf8'),'本地改动\n')
  assert.equal(git('write-tree'),index)
  assert.deepEqual(errors,[])
})
