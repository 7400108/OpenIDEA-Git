import { createLogActions } from './log-actions.js'
import { createFileActions } from './file-actions.js'
import { lanes } from './lanes.js'
import { renderDiff } from './diff.js'
import { invoke, onNavigate, openProjectFile, openCommitLink } from './bridge.js'
import { refTree, fileTree, changeRows, syncBadges } from './trees.js'
import { wireLayout } from './layout.js'

const $ = id => document.getElementById(id)
const isMac=/^Mac/.test(navigator.platform)
const modifier=isMac?'Meta':'Control'
const diffShortcut=isMac?'⌘D':'Ctrl+D'
const commitShortcut=isMac?'⌘↩':'Ctrl+Enter'
const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[ch])
const paths = {
  moon:'M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  remote:'M7 17h11a4 4 0 0 0 0-8 6.5 6.5 0 0 0-12-1 4.5 4.5 0 0 0 1 9',
  pick:'M11 15a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm10 1a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM7 11Q13 9 14 3l3 9m-3-9Q9 1 6 6q6 1 8-3Z',
  merge:'M6 3v13M3 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0M18 16c0-6-12-3-12-10m9 13a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  rebase:'M4 19h4V9a5 5 0 0 1 5-5h7M16 1l4 3-4 4m-3 10h7m-4-4 4 4-4 4',
  reset:'M3 5v6h6M4 10a8.5 8.5 0 1 1 .7 6M12 7v6l4 2',
  star:'M12 2l3 6 7 1-5 5 1.2 7L12 18l-6.2 3L7 14 2 9l7-1Z',
  edits:'M13 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6 M10 11l8-8a2.12 2.12 0 1 1 3 3l-8 8-4 1z',
  calendar:'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2M7 3v4m10-4v4M3 10h18',
  branch:'M6 3v12 M6 15c0-6 12-1 12-8 M3 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0 M15 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  files:'M5 3h9l5 5v13H5z M13 3v6h6 M9 13h6 M9 17h4',
  source:'M13 3h8v8M21 3 10 14M10 5H4v15h15v-6',
  add:'M12 4v16M4 12h16',minus:'M4 12h16',
  undo:'M3 11h12a6 6 0 0 1 6 6v2M9 5l-6 6 6 6',
  stash:'M3 3h18v5H3zM5 8v13h14V8M9 12h6',
  pop:'M4 12v8h16v-8M12 15V3m-5 5 5-5 5 5',
  pull:'M20 4 5 19M5 9v10h10',
  fetch:'M3 4v17h17M8 10v6h6M8 16l4-4m3-3 2-2m3-3 1-1',
  history:'M3 11a9 9 0 1 1 2 7 M3 4v7h6 M12 7v5l3 2',
  up:'M12 20V4m-6 6 6-6 6 6',down:'M12 4v16m-6-6 6 6 6-6',
  refresh:'M20 10a8 8 0 1 0-1 7 M20 4v6h-6',search:'M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0 M15 15l6 6',
  right:'M9 6l6 6-6 6',expand:'M6 9l6 6 6-6',
  commit:'M2 12h5m10 0h5 M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0',
  ok:'M4 12l5 5L20 6',close:'M5 5l14 14M5 19L19 5',copy:'M8 8h12v13H8z M15 5V3H3v13h2',
  folder:'M2.5 6a2 2 0 0 1 2-2h5l2.5 3h7.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z',compare:'M4 8h15l-4-4M20 16H5l4 4',
  panel:'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M12 4v16',
  single:'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M7 9h10M7 14h6', left:'M15 6l-6 6 6 6',
  fit:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',wrap:'M3 5h18M3 11h14a3.5 3.5 0 0 1 0 7h-6m3-3-3 3 3 3M3 18h3',
  fold:'m7 3 5 5 5-5M7 21l5-5 5 5M5 12h14',unfold:'m7 8 5-5 5 5M7 16l5 5 5-5M5 12h14',
  tag:'M3 4h9l9 9-8 8-10-10z M8 8h.1',more:'M5 12h.1m6.9 0h.1m6.9 0h.1',
  list:'M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1',
  filter:'M3 4h18l-7 8v6l-4 2v-8z',
  tree:'M3 3h6v5H3z M14 10h7v4h-7z M14 18h7v4h-7z M6 8v12h8M6 12h8',
  erase:'M4 7h16M9 4h6m-9 3 1 14h10l1-14m-8 4v6m4-6v6'
}
const icon = name => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`
const btn = (act, label, glyph='', cls='', attrs='') => `<button class="${cls}" data-do="${act}" ${attrs}>${glyph ? icon(glyph) : ''}${label}</button>`
const square = (act, title, glyph, attrs='') => btn(act,'',glyph,'square plain',`title="${esc(title)}" aria-label="${esc(title)}" ${attrs}`)
const empty = (title, hint='', glyph='files') => `<div class="empty">${icon(glyph)}<b>${esc(title)}</b>${esc(hint)}</div>`
const short = hash => hash.slice(0,8)
function avatar(author){
  const name=author?.trim()||'?'
  let seed=0
  for(const char of name)seed=(seed*31+char.codePointAt(0))>>>0
  const hue=[211,163,269,330,22,182,235][seed%7]
  return `<span class="avatar" aria-hidden="true" style="--hue:${hue}">${esc(Array.from(name)[0].toUpperCase())}</span>`
}
const date = iso => new Date(iso).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
const disabled = test => test ? 'disabled' : ''
let workspace='', manual=false, projectList=[], checking=false
let pendingRoute, followFrom, state, filter='', scope='', fileFilter='', commits=[], detailFiles=[]
const selectedCommits=new Set()
let selectionAnchor=0
let refSearch='', logFilters={}, detail, changeIndex=0, wrap, flatFiles=false
let whitespace='none', highlightWords=true, fullContext=false, currentFile, previousSplit
let logIndex=0, split=true, activeDiff, busy=false, toastTimer, viewId=0, diffId=0, queryId=0, delay
let tab='history', localFilter='', stashHash=''
const drafts=new Map()
const draftKey=()=>state.root+'\0'+(state.branch||state.head)
const localGroups={tracked:'更改',untracked:'未跟踪的文件'}
const current = () => state.branch || '分离 HEAD · ' + short(state.head)

async function api(op, data={}) {
  const response=await invoke(op==='action'?'git_action':'git_read',{op,workspace,manual,followFrom,root:state?.root||'',data})
  return op==='history'?response.commits:response
}
function toast(message, error=false) {
  clearTimeout(toastTimer)
  const surface=$('full-diff').open?$('full-diff'):document.body
  if($('toast').parentNode!==surface)surface.append($('toast'))
  $('toast').textContent=message
  $('toast').className=error?'error':''
  $('toast').hidden=false
  toastTimer=setTimeout(() => $('toast').hidden=true, error ? 11000 : 3000)
}
function modal(title, html, label, danger=false) {
  $('question').textContent=title
  $('prompt').innerHTML=html
  $('ok').disabled=false
  $('ok').textContent=label
  $('ok').className=danger?'danger':'primary'
  const dialog=$('modal')
  dialog.returnValue=''
  dialog.showModal()
  return new Promise(resolve => {
    dialog.onclose=() => resolve(dialog.returnValue === 'ok' ? Object.fromEntries(new FormData(dialog.querySelector('form'))) : null)
  })
}
function projectPicker() {
  const name=projectList.find(p=>p.path===workspace)?.name || state?.name || '选择项目'
  const label=modeLabel()
  return btn('project',`<span class="cut">${esc(name)}</span>${icon('expand')}`,'folder','repo plain',`title="${esc(label+' · '+workspace)}"`)
}
const modeLabel=()=>manual?'固定项目':followFrom!==undefined?'当前目录 · 跟随切换':'跟随 Codex'
const themeKey='openidea-git.theme'
try {
  if(localStorage.getItem(themeKey)==='dark')document.documentElement.dataset.theme='dark'
} catch { /* Sandboxed panels may not expose local storage. */ }
function themeButton(){
  const dark=document.documentElement.dataset.theme==='dark'
  return square('theme',dark?'切换到浅色背景':'切换到深色背景',dark?'sun':'moon')
}
function header() {
  const s=state
  $('tabs').innerHTML=[['changes','本地更改','edits',s?.changedCount],['stashes','贮藏','stash',s?.stashes?.length],['history','日志','history']]
    .map(([key,label,glyph,count])=>btn(key,label+(count?`<span class="count">${count}</span>`:''),glyph,
      tab===key?'active':'',(!s?'disabled ':'')+(tab===key?'aria-current="page"':''))).join('')
  const folder=s?.root||workspace
  $('location').innerHTML=`<span class="follow">${modeLabel()}</span>
    <span class="cut flex" title="${esc(folder)}">${esc(folder||'未选择本地项目')}</span>
    ${s?`<span class="key-tips"><kbd>${diffShortcut}</kbd> 对比文件 <kbd>F4</kbd> 打开文件 <kbd>F7</kbd> 下一处差异</span>`:''}`
  if (!s) {
    document.title='Git'
    $('top').innerHTML=`${projectPicker()}<span class="flex"></span>${themeButton()}${square('refresh','刷新项目','refresh')}`
    $('notice').hidden=true
    return
  }
  document.title=s.name+' · OpenIDEA Git'
  const local=s.branches.find(b=>b.current)
  const badges=tab==='history'&&local?syncBadges(local,refName(local)):''
  $('top').innerHTML=`${projectPicker()}
    ${btn('switch-branch',`<span class="cut">${esc(current())}</span>${icon('expand')}`,'branch','current',`title="切换分支 · 当前分支 ${esc(current())}" aria-label="切换分支，当前为 ${esc(current())}"`)}
    ${badges?`<div class="gt-sync">${badges}</div>`:''}
    ${themeButton()}${square('refresh','刷新仓库','refresh')}`
  const conflict=s.conflictCount
  $('notice').hidden=!s.operation && !conflict
  $('notice').textContent=[s.operation && s.operation+' 进行中',conflict && conflict+' 个冲突文件'].filter(Boolean).join(' · ')
  $('notice').insertAdjacentHTML('beforeend',logActions.banner(s))
}
function searchBox(placeholder) {
  return `<label class="search">${icon('search')}<input id="search" type="search" aria-label="${placeholder}" placeholder="${placeholder}" value="${esc(filter)}" maxlength="512"></label>`
}
function renderRefs(){
  const branches=state.branches.map(b=>({...b,favorite:favorite(b)}))
  $('ref-tree').innerHTML=refTree(branches,state.tags||[],scope,refSearch,flatBranches)
  for(const b of $('ref-tree').querySelectorAll('[data-do="log-ref"]:not([data-ref="all"])')){
    b.setAttribute('aria-haspopup','menu')
    b.title+='\n单击查看历史，右键管理分支或标签'
  }
}
function treeToggle(open,title,prefix){
  return square(prefix+(open?'-open':'-close'),(open?'展开':'折叠')+title,open?'unfold':'fold')
}
function scopeName(){
  if(scope==='all')return '全部分支'
  if(!scope)return 'HEAD · '+current()
  return scope.replace(/^refs\/(heads|remotes|tags)\//,'')
}

let flatBranches=false
function favorite(b){
  const key=refName(b)
  if(state.unstarred?.includes(key))return false
  return state.favorites?.includes(key)||/^(main|master)$/.test(b.remote?b.name.slice(b.name.indexOf('/')+1):b.name)
}
function updateRail(){
  const rail=$('references').querySelector('.rail')
  if(!rail)return
  const t=logActions.context(scope)
  const tools=logActions.controls(t)
  const control=i=>{
    const [key,title,icon,off]=tools[i]
    return square(key,title,icon,`data-tool="ref" data-ref="${esc(t?.ref||'')}" ${disabled(off)}`)
  }
  const undo=logActions.canRestore(state.root)?square('restore-ref','恢复刚删除的本地分支或标签','undo'):''
  rail.innerHTML=`${control(0)}${control(1)}${control(2)}${undo}
    ${square('switch-selected','切换到选中的分支','branch',disabled(!scopeBranch()||scopeBranch().current))}
    ${square('to-head','显示当前分支的提交','commit')}${control(3)}${control(4)}
    <div role="separator"></div>
    ${square('fetch','拉取远程分支（Fetch）','fetch',disabled(!state.remotes?.length))}
    ${control(5)}${control(6)}
    ${square('refresh','刷新分支和提交','refresh')}
    <div role="separator"></div>
    ${square('flat-branches',flatBranches?'按目录分组':'平铺分支',flatBranches?'tree':'list')}
    ${treeToggle(true,'分支树','refs')}${treeToggle(false,'分支树','refs')}
    ${square('bookmarks','查看提交书签','star',disabled(!state.bookmarks?.length))}`
  showFetchState()
}
function refPanel(){
  $('references').innerHTML=`<div class="ref-search"><label class="search">${icon('search')}<input id="ref-search" type="search" aria-label="分支或标签" placeholder="分支或标签" maxlength="512" value="${esc(refSearch)}"></label>
    ${square('ref-drawer','隐藏分支树','left')}</div>
    <div class="scroll" id="ref-tree"></div>
    <div class="rail" role="toolbar" aria-label="分支操作"></div>`
  renderRefs()
  updateRail()
}

function logTools(){
  const {author,since,until,regex,icase}=logFilters
  const chip=(key,name,text)=>btn('filter-'+key,`<span class="cut">${esc(text||name)}</span>${icon('expand')}`,'','plain filter-button'+(text?' chosen':''),`title="${esc(name+(text?' · '+text:''))}"`)
  const toggle=(key,name,label,on)=>btn(key,label,'','plain filter-mode'+(on?' chosen':''),`aria-label="${name}" title="${name}" aria-pressed="${!!on}"`)
  const ref=scopeName()
  $('tools').innerHTML=`<div class="log-toolbar">
    ${square('ref-drawer','显示分支树','panel')}
    <div class="query">${searchBox('文本或哈希')}${toggle('regex','正则表达式','.*',regex)}${toggle('case','区分大小写','Cc',icase===false)}</div>
    <div class="scope ${scope==='all'?'':'chosen'}">
    ${btn('scope-select',`<span class="cut">${esc(ref)}</span>`,scope.startsWith('refs/tags/')?'tag':'branch','plain',`title="${esc(ref)}" aria-label="筛选分支或标签"`)}
    ${scope==='all'?'':square('clear-scope','查看全部分支','close')}</div>
    ${chip('author','用户',author)}${chip('date','日期',[since,until].filter(Boolean).join(' – '))}${chip('path','路径',fileFilter)}
    ${square('log-filters','用户、日期和路径筛选','filter',`aria-pressed="${!!(author||since||until||fileFilter)}"`)}
    ${square('clear-filters','清除日志筛选','erase')}
    ${square('reload-log','刷新日志','refresh')}
    </div>`
}
function fileLabel(path,mark) {
  const slash=path.lastIndexOf('/')
  return `<span class="mark ${mark==='?'?'new':esc(mark)}">${esc(mark)}</span>
    <span class="path flex"><span class="cut">${esc(path.slice(slash+1))}</span>${slash>0?`<span class="cut muted folder">${esc(path.slice(0,slash))}</span>`:''}</span>`
}
function toggleTree(prefix,open){
  const root=$(prefix==='refs'?'ref-tree':tab==='changes'?'list':'file-tree')
  for(const folder of root.querySelectorAll('details'))folder.open=open
  if(prefix==='files'&&!open&&currentFile&&root.querySelector('details .active')){
    selectRow(root,null)
    clearPreview()
  }
}
function selectRow(root,button){
  const previous=root.querySelector('.active')
  previous?.classList.remove('active')
  if(previous?.hasAttribute('aria-pressed'))previous.setAttribute('aria-pressed','false')
  if(!button)return
  const next=button.closest('.item')||button
  next.classList.add('active')
  if(next.hasAttribute('aria-pressed'))next.setAttribute('aria-pressed','true')
}
function clearPreview() {
  diffId++
  activeDiff=null
  currentFile=null
  $('diff-title').textContent='文件差异'
  $('diff').innerHTML=detailFiles.length?'<div class="preview-hint" role="status">选择文件以预览其更改</div>':''
}
function clearView() {
  viewId++
  detail=null
  detailFiles=[]
  clearPreview()
  $('intro').innerHTML=''
  $('intro').className=''
}
async function openDiff(f,hash,retainIndex=false) {
  const id=++diffId
  if(!retainIndex)changeIndex=0
  currentFile=f
  $('diff-title').textContent=state.name+' · '+f.path
  activeDiff=null
  $('diff').innerHTML=empty('正在读取差异…')
  try {
    const oldPath=tab!=='changes'||['R','C'].includes(f.staged?f.x:f.y)?f.oldPath:undefined
    const response=await api(tab==='stashes'?'stashDiff':'diff',{path:f.path,oldPath,
      staged:f.staged,untracked:!!f.untracked,hash,base:detail?.base,whitespace,context:fullContext?100000:3})
    if(id!==diffId)return
    activeDiff={f,hash,response,oldPath}
    drawDiff()
    if(retainIndex||fullContext)moveChange(0)
  } catch(e) { if(id===diffId) $('diff').innerHTML=empty('无法预览文件',e.message) }
}
// Follow pane width until the user explicitly changes wrapping.
const wrapLines=()=>wrap??($('diff').clientWidth<720)
new ResizeObserver(()=>{
  if(wrap!==undefined||!activeDiff)return
  const pane=$('diff'), on=wrapLines()
  pane.querySelector('.diff-body')?.classList.toggle('df-wrap',on)
  pane.querySelector('[data-do=wrap]')?.setAttribute('aria-pressed',String(on))
}).observe($('diff'))
function drawDiff() {
  const wrapped=wrapLines()
  const {f,hash,response,oldPath}=activeDiff
  const hunkAction=tab==='changes'&&response.patchId?(f.staged?'unstage':'stage'):''
  const {html,added,removed,count}=renderDiff(response,split,highlightWords,hunkAction)
  const files=detailFiles
  const index=files.indexOf(f)
  const base=detail.parents?.[0]
  const left=tab==='changes'?(f.staged?(state.head?short(state.head):'空版本'):['?','A'].includes(f.mark)?'空版本':'暂存区')
    :detail.base?short(detail.base):base&&!f.untracked?short(base):'空版本'
  const right=tab==='changes'?(f.staged?'暂存区':'当前版本'):tab==='stashes'?detail.ref:hash?short(hash):'工作区'
  $('diff-title').textContent=`${state.name} · ${f.path}（${left} ↔ ${right}）`
  const title=(rev,p,eol)=>{
    const end=p.lastIndexOf('/')+1
    return `<span title="${esc(p)}"><code>${esc(rev)}</code><span dir="auto" class="cut">${esc(p.slice(0,end))}<b>${esc(p.slice(end))}</b></span>${eol?`<small class="badge">${esc(eol)}</small>`:''}</span>`
  }
  const nav=(act,text,glyph,off)=>square(act,text,glyph,disabled(off))
  const option=(act,text,glyph,on)=>square(act,text,glyph,`aria-pressed="${!!on}"`)
  const opts=(pairs,value)=>pairs.map(([key,label])=>`<option value="${key}" ${key===value?'selected':''}>${label}</option>`).join('')
  changeIndex=Math.min(changeIndex,Math.max(0,count-1))
  const fileButtons=`${nav('prev-file','上一个文件','left',index<=0)}
    <span class="file-position">${index+1}/${files.length} 个文件</span>
    ${nav('next-file','下一个文件','right',index>=files.length-1)}`
  $('diff').innerHTML=`<div class="diff-tools">
    ${f.hasStaged&&f.hasWork?`<select id="diff-side" aria-label="查看差异版本" title="此文件已部分暂存">
      ${opts([['work','未暂存'],['index','已暂存']],f.staged?'index':'work')}</select>`:''}
    ${nav('prev-change','上一处差异','up',!count||!changeIndex)}${nav('next-change','下一处差异','down',!count||changeIndex>=count-1)}
    ${$('full-diff').open?fileButtons:''}
    <i></i><div class="diff-modes" role="group" aria-label="对比方式">${option('split','并排对比','panel',split)}${option('unified','统一对比','single',!split)}</div>
    <select id="whitespace" aria-label="空白处理" title="空白处理">${opts([['none','不忽略'],['space','忽略空白数'],['all','忽略所有空白'],['eol','忽略行尾空白']],whitespace)}</select>
    <select id="words" aria-label="高亮方式" title="高亮方式">${opts([['word','高亮单词'],['line','高亮行']],highlightWords?'word':'line')}</select>
    ${option('context',fullContext?'折叠未改动行':'展开未改动行',fullContext?'fold':'unfold',fullContext)}
    ${option('wrap','自动换行','wrap',wrapped)}
    ${btn('open-source','<span>打开项目文件</span><kbd>F4</kbd>','source','plain','title="打开项目文件 (F4)" aria-label="打开项目文件 (F4)" aria-keyshortcuts="F4"')}
    ${square('file-history','查看文件历史','history')}
    <span class="flex"></span>
    <span class="diff-stats"><code class="green">+${added}</code> <code class="red">−${removed}</code></span>
    <small id="diff-count" aria-live="polite">${count?`${changeIndex+1} / ${count} 处差异`:'无文本差异'}</small>
    ${square('diff-options','差异显示选项','more')}
    ${square('zoom-diff',($('full-diff').open?'还原差异':'放大差异')+` (${diffShortcut})`,'fit',`aria-keyshortcuts="${modifier}+D"`)}
    </div>
    <div class="revisions ${split?'two':''}">${split?title(left,oldPath||f.path,response.leftEol):''}${title(right,f.path,response.rightEol)}</div>
    <div class="diff-body ${wrapped?'df-wrap':''}">${html}</div>`
}
let openingFile=false
async function openSource(){
  if(openingFile||!currentFile||!detail)return
  const id=diffId
  openingFile=true
  try {
    const {path}=await api('source',{path:currentFile.path,hash:detail.hash,base:detail.base,untracked:!!currentFile.untracked,stash:tab==='stashes'})
    if(id!==diffId||pendingRoute!==undefined||$('modal').open)return
    if(!await openProjectFile(path) && id===diffId && !$('modal').open){
      const answer=modal('打开项目文件',`<p>当前 Codex 未提供直接打开文件的功能。可复制路径，在项目中定位此文件。</p>
        <input readonly autofocus aria-label="项目文件路径" value="${esc(path)}">`,'复制路径')
      $('prompt').querySelector('input').select()
      if(await answer)await copyValue(path,'文件路径')
    }
  } catch(e) {
    if(id===diffId)toast(e.message,true)
  } finally {openingFile=false}
}
function zoomDiff(on){
  const dialog=$('full-diff')
  if(dialog.open===on || (on&&!currentFile))return
  const area=$('diff').querySelector('.diff-body')
  const top=area?.scrollTop||0, left=area?.scrollLeft||0
  if(on){
    previousSplit=split
    split=true
    dialog.append($('diff'))
    dialog.showModal()
  }else{
    dialog.close()
    if($('toast').parentNode===dialog)document.body.append($('toast'))
    $('viewer').append($('diff'))
    split=previousSplit
  }
  if(activeDiff){
    drawDiff()
    $('diff').querySelector('.diff-body').scrollTo(left,top)
  }
}
function revealRow(button){
  if(!button)return
  for(let folder=button.closest('details');folder;folder=folder.parentElement.closest('details'))folder.open=true
  button.scrollIntoView({block:'nearest',inline:'nearest'})
}
function changeFile(step){
  const index=detailFiles.indexOf(currentFile)+step
  const next=detailFiles[index]
  if(!next)return
  const local=tab==='changes'
  const root=$(local?'list':'intro')
  const el=root.querySelector(`[data-do="${local?'file':'detail-file'}"][data-i="${index}"]`)
  if(el)selectRow(root,el)
  revealRow(el)
  return openDiff(next,detail.hash)
}
function redrawDiff(){
  if(!activeDiff)return
  const area=$('diff').querySelector('.diff-body')
  const top=area.scrollTop, left=area.scrollLeft
  drawDiff()
  $('diff').querySelector('.diff-body').scrollTo(left,top)
}
function moveChange(step){
  const rows=$('diff').querySelectorAll('[data-change]')
  if(!rows.length)return
  changeIndex=Math.min(rows.length-1,Math.max(0,changeIndex+step))
  rows[changeIndex].scrollIntoView({block:'center',inline:'nearest'})
  $('diff-count').textContent=`${changeIndex+1} / ${rows.length} 处差异`
  $('diff').querySelector('[data-do="prev-change"]').disabled=!changeIndex
  $('diff').querySelector('[data-do="next-change"]').disabled=changeIndex===rows.length-1
}
const refName = b => (b.remote?'refs/remotes/':'refs/heads/')+b.name
const scopeBranch = () => state.branches.find(b=>scope?refName(b)===scope:b.current)
function showFiles(index=-1){
  $('file-tree').innerHTML=flatFiles?detailFiles.map((f,i)=>btn('detail-file',fileLabel(f.path,f.untracked?'?':f.status),'','plain flat-file'+(index===i?' active':''),`data-i="${i}" title="${esc(f.path)}"`)).join(''):
    fileTree(detailFiles,state.name,index)
}

async function showComparison(base,hash){
  document.body.classList.remove('refs-open')
  document.body.classList.add('focused')
  clearView()
  const id=viewId
  const info=await api('comparison',{base,hash})
  if(viewId!==id)return
  detailFiles=info.files
  detail={...info,message:short(base)+' → '+(hash?short(hash):'工作区')}
  return commitInfo(detail)
}
function commitInfo(d){
  $('intro').innerHTML=`<div class="file-tools">
    ${square('flat-files',flatFiles?'按目录显示':'平铺文件',flatFiles?'tree':'list')}
    <span class="cut flex">${d.files.length} 个文件</span>
    ${treeToggle(true,'目录','files')+treeToggle(false,'目录','files')}
    </div><div class="scroll" id="file-tree"></div>
    <section id="commit-info"><strong class="desc">${esc(d.message||'（无提交说明）')}</strong>
      ${d.base?`<div class="compare-summary">${d.hash?`左侧独有 ${d.left} 个提交 · 右侧独有 ${d.right} 个提交`:'与已跟踪的本地文件比较'}${btn('exit-compare','返回提交详情','left','plain')}</div>`:`
      <div class="byline">${avatar(d.author)}
        <div class="flex"><div class="cut" title="${esc(d.author)}">${esc(d.author)}</div>${d.email?`<div class="cut muted" title="${esc(d.email)}">${esc(d.email)}</div>`:''}</div>
      </div>
      <div class="commit-time">${icon('calendar')}${esc(date(d.date))}</div>
      <div class="commit-refs">${btn('copy',short(d.hash)+icon('copy'),'','hash plain',`data-hash="${d.hash}" title="复制提交 ID"`)}
      ${tab==='stashes'?esc(d.ref):d.parents?.length?`<span>父提交</span>${d.parents.map(p=>btn('find-parent',short(p),'','hash plain',`data-hash="${p}" title="查看父提交"`)).join(' ')}`:''}</div>`}</section>`
  showFiles()
  for(const action of $('intro').querySelectorAll('[data-do^="files-"]'))action.hidden=flatFiles
  if(!d.files.length){
    $('diff').innerHTML=empty('没有文件改动')
    return
  }
  clearPreview()
  if(fileFilter&&tab==='history'){
    const i=d.files.findIndex(f=>f.path===fileFilter||f.oldPath===fileFilter)
    if(i>=0)$('file-tree').querySelector(`[data-do=detail-file][data-i="${i}"]`)?.scrollIntoView({block:'nearest'})
  }
}
async function showCommit(c) {
  clearView()
  const id=viewId
  const intro=$('intro')
  intro.innerHTML=empty('正在读取提交…','','commit')
  const d=await api('detail',{hash:c.hash})
  if(viewId!==id)return
  detailFiles=d.files
  detail=d
  return commitInfo(d)
}
function logDate(iso) {
  const d=new Date(iso),today=new Date(),yesterday=new Date(today)
  yesterday.setDate(today.getDate()-1)
  const time=d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})
  if(d.toDateString()===today.toDateString())return '今天 '+time
  if(d.toDateString()===yesterday.toDateString())return '昨天 '+time
  if(d.getFullYear()!==today.getFullYear())return d.toLocaleDateString('zh-CN')
  return d.toLocaleDateString('zh-CN',{month:'2-digit',day:'2-digit'})+' '+time
}
function selectCommits(button,range){
  const index=Number(button.dataset.i)
  if(range){
    const first=Math.min(selectionAnchor,index),last=Math.max(selectionAnchor,index)
    if(last-first>=50)return toast('一次最多选择 50 条提交')
    selectedCommits.clear()
    for(let i=first;i<=last;i++)selectedCommits.add(commits[i].hash)
  }else{
    if(!selectedCommits.size)selectedCommits.add(commits[logIndex].hash)
    if(selectedCommits.has(button.dataset.hash))selectedCommits.delete(button.dataset.hash)
    else if(selectedCommits.size>=50)return toast('一次最多选择 50 条提交')
    else selectedCommits.add(button.dataset.hash)
    selectionAnchor=index
  }
  if(selectedCommits.size<2){
    const hash=selectedCommits.values().next().value||button.dataset.hash
    return click($('list').querySelector('[data-do=log][data-hash="'+hash+'"]'))
  }
  for(const row of $('list').querySelectorAll('[data-do=log]')){
    row.closest('.item').classList.toggle('multi-selected',selectedCommits.has(row.dataset.hash))
    row.closest('.item').classList.remove('active')
  }
  toast('已选择 '+selectedCommits.size+' 条提交，右键查看可用操作')
}
async function historyList(more=false) {
  const q=++queryId, list=$('list')
  if(!more){selectedCommits.clear();selectionAnchor=0}
  if(!more) { commits=[]; logIndex=0; clearView(); list.innerHTML=empty('正在读取历史…','','history') }
  let page
  try {
    page=await api('history',{...logFilters,skip:commits.length, branch:scope==='all'?'':scope, all:scope==='all', search:filter,path:fileFilter})
  } catch(e) {
    if(q===queryId) {
      if(!more) list.innerHTML=empty('无法读取日志',e.message,'history')
      else toast(e.message,true)
    }
    return
  }
  if(q!==queryId)return
  commits.push(...page)
  const graph=lanes(commits,39)
  const scroll=more?list.scrollTop:0
  list.innerHTML=commits.map((c,i)=>{
    const ref=c.refs?.replace('HEAD -> ','')
    const message=`${graph[i]}${state.bookmarks?.includes(c.hash)?'<span class="bookmarked" title="已加书签">★</span>':''}${ref?`<span class="log-tag" title="${esc(c.refs)}">${icon('tag')}<span class="cut">${esc(ref)}</span></span>`:''}
      <span class="subject cut flex">${esc(c.subject||'（无标题）')}</span>
      <span class="author">${avatar(c.author)}<span class="cut">${esc(c.author)}</span></span><time class="cut" title="${esc(date(c.date))}">${esc(logDate(c.date))}</time>`
    const hint=esc([c.subject,c.refs,c.author+' · '+date(c.date),c.hash].filter(Boolean).join('\n'))
    return `<div class="item history ${i===logIndex?'active':''} ${c.hash===state.head?'head':''}">${btn('log',message,'','entry',`aria-haspopup="menu" data-i="${i}" data-hash="${esc(c.hash)}" title="${hint}"`)}</div>`
  }).join('')||empty(state.head||state.branches.length?'没有匹配的提交':'尚无提交',scopeName(),'history')
  if(selectedCommits.size>1)for(const row of list.querySelectorAll('[data-do=log]')){
    row.closest('.item').classList.toggle('multi-selected',selectedCommits.has(row.dataset.hash))
    row.closest('.item').classList.remove('active')
  }
  if(page.length===100)list.insertAdjacentHTML('beforeend',btn('more','加载更早的提交','down','more'))
  list.scrollTop=scroll
  if(!more && commits.length)await showCommit(commits[0])
}
async function showStash(row){
  clearView()
  const id=viewId
  stashHash=row.hash
  $('intro').innerHTML=empty('正在读取贮藏…')
  const d=await api('stashDetail',{hash:row.hash})
  if(id!==viewId)return
  detailFiles=d.files
  detail={...d,ref:row.ref}
  return commitInfo(detail)
}
const stashActions={
  pop:{label:'弹出并删除',glyph:'pop',tip:'将改动应用到当前工作区。只有应用成功才删除这条贮藏，遇到冲突会保留记录。',done:'已应用改动并删除这条贮藏'},
  apply:{label:'弹出并保留',glyph:'undo',tip:'将改动应用到当前工作区，并在贮藏列表中保留这条记录。',done:'已应用贮藏，原记录已保留'},
  drop:{label:'删除贮藏',glyph:'erase',tip:'仅删除这条贮藏，工作区和暂存区保持原样。删除后无法在面板中恢复。',done:'已删除这条贮藏，工作区未改动'}
}
function showStashes(){
  const items=state.stashes
  const index=Math.max(0,items.findIndex(x=>x.hash===stashHash))
  $('tools').innerHTML=`<div class="row"><b class="flex">贮藏 · ${items.length}</b>
    ${btn('apply-stash','弹出并保留…','undo','small',disabled(!items.length||state.operation||state.conflictCount))}</div>`
  $('list').innerHTML=items.map((s,i)=>`<div class="item ${i===index?'active':''}">${btn('stash-detail',
    `<span class="stack"><span class="cut">${esc(s.subject||s.ref)}</span>
      <span class="cut muted">${esc(s.ref)} · ${esc(logDate(s.date))}</span></span>`,
    'stash','entry',`data-i="${i}" title="${esc(s.subject)}\n右键查看贮藏操作" aria-haspopup="menu"`)}
    ${square('stash-menu',s.ref+' 的贮藏操作','more','aria-haspopup="menu"')}</div>`).join('')||empty('暂无贮藏','这里显示当前仓库的 Git stash 记录。')
  if(items.length)return showStash(items[index])
  $('diff').innerHTML=empty('没有可预览的贮藏')
}
async function manageStash(kind,index){
  if(tab!=='stashes')return
  const items=state.stashes
  // A context menu may target a different row from the open preview.
  if(!Number.isInteger(index))index=Number($('list').querySelector('.active [data-do=stash-detail]')?.dataset.i)
  const row=items[index]
  if(!row)throw new Error('贮藏记录已变化，请刷新后重试')
  const {ref,hash,subject}=row
  const {label,tip,done}=stashActions[kind]
  const {files}=detail?.hash===hash?detail:await api('stashDetail',{hash})
  const ok=await modal(label,`<p>${esc(state.name)} · ${esc(current())}</p>
    <p><b>${esc(ref)}</b> · ${esc(short(hash))}</p>
    <p class="muted">${esc(subject)}</p>
    <div class="preview">${files.map(f=>esc(f.path)).join('\n')||'没有文件改动'}</div>
    <small>${tip}</small>`,label,kind==='drop')
  if(!ok)return
  await writeChange(kind,{ref,hash})
  if(kind!=='apply'&&stashHash===hash)stashHash=items[index+1]?.hash||items[index-1]?.hash||''
  if(kind!=='drop'){
    tab='changes'
    localFilter=''
  }
  await refresh()
  toast(done)
}
function localTree(){
  const list=$('list')
  const closed=new Set([...list.querySelectorAll('details:not([open])')].map(d=>d.closest('[data-group]').dataset.group+'\0'+d.dataset.path))
  const hidden=new Set([...list.querySelectorAll('[data-group] > .local-files[hidden]')].map(d=>d.parentElement.dataset.group))
  const query=localFilter.trim().toLowerCase()
  detailFiles=changeRows(state.files.filter(f=>f.path.toLowerCase().includes(query)))
  const lists=state.changelists||[]
  const assignments=new Map(lists.flatMap(l=>l.paths.map(path=>[path,l.name])))
  for(const file of detailFiles)if(file.group==='tracked')file.list=assignments.get(file.path)||''
  const groups=[['tracked',localGroups.tracked,''],...lists.map(l=>['list:'+l.name,l.name,l.name]),['untracked',localGroups.untracked]].map(([group,title,name])=>{
    const files=detailFiles.filter(f=>f.list===name)
    if(!files.length&&(!name||query))return ''
    const folded=hidden.has(group)
    const hint=group==='untracked'?'右键加入版本控制或移到回收站':'右键提交、暂存、取消暂存或贮藏'
    const attrs=`aria-haspopup="menu" aria-expanded="${!folded}" title="${hint}"`
    const label=`<span class="cut">${esc(title)}</span><span class="group-count">${files.length} 个文件${name&&state.activeList===name?' · 默认目标':''}</span>`
    return `<section data-group="${esc(group)}"><div class="group">
      ${btn('group',label,folded?'right':'expand','plain flex',attrs)}
      ${square('group-menu',title+'操作','more','aria-haspopup="menu"')}
      </div><div class="local-files" ${folded?'hidden':''}>${files.length?fileTree(files,state.name,-1,{local:true}):''}</div></section>`
  }).join('')
  list.innerHTML=groups||empty(query?'没有匹配的文件':'工作区干净','','ok')
  for(const d of list.querySelectorAll('details')){
    if(closed.has(d.closest('[data-group]').dataset.group+'\0'+d.dataset.path))d.open=false
  }
}
function showChanges(previous){
  const count=state.files.filter(f=>!f.conflict&&![' ','?'].includes(f.x)).length
  const title=count?`提交暂存区全部 ${count} 个文件 (${commitShortcut})`:'右键文件或文件夹可暂存或直接提交'
  $('tools').innerHTML=`<div class="row">
    <label class="search">${icon('search')}<input id="local-search" type="search" aria-label="筛选更改" title="按文件名或路径筛选" placeholder="筛选文件" value="${esc(localFilter)}"></label>
    ${treeToggle(true,'目录','files')}${treeToggle(false,'目录','files')}
    ${square('list-create','新建更改列表','add')}
    ${square('file-op-patch-apply','应用补丁','files')}
    ${btn('commit','提交'+(count?' ('+count+')':''),'commit','primary small',disabled(!count||state.operation||state.conflictCount)+` title="${title}" aria-keyshortcuts="${modifier}+Enter"`)}</div>`
  return showLocalFiles(previous)
}
function showLocalFiles(previous){
  clearView()
  detail={hash:''}
  localTree()
  if(!detailFiles.length){
    $('diff').innerHTML=empty(state.files.length?'没有匹配的文件':'没有本地更改','','ok')
    return
  }
  const selected=previous&&detailFiles.find(f=>f.path===previous.path)
  if(!selected)return clearPreview()
  const row=$('list').querySelector(`[data-do=file][data-i="${selected.index}"]`)
  if(!row||row.closest('[hidden],details:not([open])'))return clearPreview()
  selectRow($('list'),row)
  return openDiff(selected,'')
}
function writeChange(kind,data={}){
  return api('action',{kind,head:state.head,branch:state.branch,...data})
}
async function resolveConflict(file){
  if(!file?.conflict)return
  if(!await modal('标记为已解决',`<p>请确认已经解决 ${esc(file.path)} 中的冲突。将暂存当前文件内容。</p>`,'标记为已解决'))return
  await writeChange('stage',{paths:[file.path],resolve:true})
  await refresh()
}
async function changeHunk(hunk){
  if(tab!=='changes'||!activeDiff?.response.patchId)return
  const {f,response}=activeDiff
  await writeChange('hunk',{path:f.path,staged:f.staged,hunk,patchId:response.patchId})
  await refresh()
}
async function confirmChanges(mode,files,target){
  const stash=mode==='stashPaths', rollback=mode==='untrackPaths'
  const verb=rollback?'回滚加入版本控制':stash?'贮藏':'提交'
  const scope=target?(target.path||target.list||localGroups[target.group])+(target.filter?' · 已筛选':''):'整个暂存区'
  const key=JSON.stringify([draftKey(),mode,target])
  const tip=rollback?'将这些新文件移回「未跟踪的文件」，清除它们的暂存状态。磁盘文件和内容都会保留。'
    :stash?'保存列出的改动，然后从本地更改中移除。可以在「贮藏」中应用这条记录。'
    :target?'提交下列文件当前保存的完整内容，包括未暂存的部分。其他文件保持原样。'
    :'提交全部已暂存的更改。未暂存的改动会留在工作区。'
  const needsMessage=!rollback
  const result=modal(needsMessage?verb+'更改':verb,`<p>${esc(state.name)} · <b>${esc(current())}</b></p>
    <div class="selection-title">${icon(target?.folder?'folder':target?'files':'commit')}
      <b class="flex cut" title="${esc(scope)}">${esc(scope)}</b><small>${files.length} 个文件</small></div>
    <div class="preview">${files.map(esc).join('\n')}</div>
    <small>${tip}</small>${needsMessage?`<textarea name="message" autofocus required maxlength="20000"
      aria-label="${verb}说明" placeholder="填写${verb}说明"></textarea>`:''}`,rollback?'确认回滚':'确认'+verb)
  if(needsMessage){
    const field=$('prompt').querySelector('[name=message]')
    field.value=drafts.get(key)??(stash?'贮藏 '+scope:'')
    field.oninput=()=>{
      $('ok').disabled=!field.value.trim()
      if(field.value)drafts.set(key,field.value)
      else drafts.delete(key)
    }
    field.oninput()
    field.select()
  }
  const answer=await result
  return answer&&{key,message:answer.message}
}
async function commitChanges(){
  const {tree,files}=await writeChange('previewCommit')
  const answer=await confirmChanges('commit',files)
  if(!answer)return
  await writeChange('commit',{tree,message:answer.message})
  drafts.delete(answer.key)
  await refresh()
  toast('已提交 '+files.length+' 个文件')
}
async function changePaths(mode,b){
  const target={path:b.dataset.path,folder:b.dataset.folder==='true',group:b.dataset.scope,list:b.dataset.list,filter:localFilter.trim()}
  const {stamp,files}=await writeChange('previewPaths',{mode,...target})
  const direct=['trackPaths','addPaths','unstagePaths'].includes(mode)
  let answer
  if(direct){
    // Only apply an immediate menu command to the files visible when it was opened.
    const expected=scopeRows(target).filter(f=>mode==='unstagePaths'?f.hasStaged:f.hasWork)
    if(expected.length!==files.length || expected.some((f,i)=>{
      const rename=mode==='unstagePaths'?f.x==='R':f.y==='R'
      return files[i]!== (rename?f.oldPath+' → '+f.path:f.path)
    }))throw new Error('文件列表已变化，请核对后重试')
  }else{
    answer=await confirmChanges(mode,files,target)
    if(!answer)return
  }
  const result=await writeChange(mode,{...target,stamp,message:answer?.message})
  if(answer)drafts.delete(answer.key)
  if(mode==='stashPaths')stashHash=result.hash
  await refresh()
  const verb={trackPaths:'已加入版本控制',untrackPaths:'已恢复为未跟踪',addPaths:'已暂存',unstagePaths:'已取消暂存',commitPaths:'已提交',stashPaths:'已贮藏'}[mode]
  toast(verb+' '+files.length+' 个文件')
}
function showView(){
  const previous=tab===document.body.dataset.tab?currentFile:null
  clearTimeout(delay)
  queryId++
  clearView()
  document.body.dataset.tab=tab
  document.body.classList.remove('focused','refs-open')
  $('references').replaceChildren()
  if(tab==='history')return showLog()
  header()
  if(tab==='changes')return showChanges(previous)
  return showStashes()
}
async function showLog(){
  clearTimeout(delay)
  document.body.classList.remove('focused','refs-open')
  header()
  refPanel()
  logTools()
  await historyList()
  setTimeout(checkRemoteUpdates,0)
}
async function refresh(selection) {
  closeMenu()
  const list=selection || await invoke('git_read',{op:'projects'})
  projectList=list.projects
  if(!pendingRoute && list.initialKey) pendingRoute=list.initialKey
  if (pendingRoute!==undefined) {
    const key=pendingRoute
    pendingRoute=undefined
    manual=false
    followFrom=undefined
    const project=projectList.find(p=>p.key===key)
    if(key && !project)throw new Error('此项目未在 Codex 中登记，请从项目菜单选择')
    if(project && project.path!==list.selected) {
      workspace=project.path
      followFrom=list.selected
    }
  }
  if (followFrom!==list.selected) followFrom=undefined
  const next=(manual || followFrom!==undefined) && projectList.some(p=>p.path===workspace)?workspace:list.selected
  if (next!==workspace) {manual=false;followFrom=undefined}
  const changed=!state || state.workspace!==next
  if (changed) {
    zoomDiff(false)
    refSearch=''
    logFilters={}
    fullContext=false
    whitespace='none'
    clearTimeout(delay)
    queryId++
    clearView()
    state=null
    workspace=next
    filter=fileFilter=scope=''
    localFilter=stashHash=''
    $('references').replaceChildren()
    document.body.classList.remove('focused')
    document.body.classList.add('no-project')
    $('tools').innerHTML=''
    header()
    $('list').innerHTML=workspace?empty('正在打开项目…',workspace,'folder'):empty('选择本地 Git 项目','请在 Codex 选择项目，或点击上方项目名称手动选择。','folder')
    if(!workspace)return
  }
  const nextState=await api('status')
  if($('full-diff').open)zoomDiff(false)
  if(state&&state.branch!==nextState.branch)clearView()
  state=nextState
  document.body.classList.remove('no-project')
  if(scope && scope!=='all' && !state.branches.some(b=>refName(b)===scope) && !state.tags?.some(t=>'refs/tags/'+t.name===scope)) scope=''
  await showView()
}
async function chooseProject() {
  const list=await invoke('git_read',{op:'projects'})
  const options=list.projects.map(p=>`<option value="${esc(p.path)}" ${manual && p.path===workspace?'selected':''}>${esc(p.name)} · ${esc(p.path)}</option>`)
  const choice=await modal('切换 Git 项目',`<select name="path" aria-label="本地项目">
    <option value="">跟随 Codex 选择的项目</option>${options.join('')}</select>
    <small>手动选择将固定此面板的仓库，可随时恢复跟随。</small>`,'打开')
  if(!choice)return
  followFrom=undefined
  manual=!!choice.path
  if(manual) workspace=choice.path
  await refresh()
}
async function followProject() {
  if (busy || checking || manual || document.hidden || $('modal').open) return
  checking=true
  const previous=workspace
  try {
    const list=await invoke('git_read',{op:'projects'})
    if(!manual && !busy && previous===workspace && list.selected!==(followFrom??workspace)) await perform(()=>refresh(list))
  } catch (e) {toast(e.message,true)}
  finally {checking=false}
}
const menu=$('branch-menu')
let menuTarget
function closeMenu(restore=false){
  if(!menuTarget)return
  menu.hidden=true
  menuTarget.classList.remove('menu-target')
  if(restore)menuTarget.focus({preventScroll:true})
  menuTarget=undefined
}
function openMenu(button,x,y){
  closeMenu()
  const local=button.closest('[data-group]')
  const stash=button.dataset.do==='stash-detail'

  const commit=button.dataset.do==='log'
  const file=button.dataset.do==='detail-file'
  const tag=button.dataset.ref?.startsWith('refs/tags/')
  let content
  if(stash)content=stashMenu(button)
  else if(local)content=pathMenu(button)
  else if(file){
    const f=detailFiles[Number(button.dataset.i)]
    if(!detail?.hash||!f)return
    content=logActions.fileMenu({name:f.path,path:f.path,deleted:f.status==='D',hash:detail.hash,type:'file'})
  }else if(commit){
    const row=commits.find(c=>c.hash===button.dataset.hash)
    if(!row)return
    const selected=selectedCommits.has(row.hash)?commits.filter(c=>selectedCommits.has(c.hash)):[]
    content=logActions.menu(selected.length>1?{type:'multi',rows:selected}:{...row,type:'commit'})
  }else content=logActions.menu(logActions.context(button.dataset.ref))
  if(!content)return
  menuTarget=button
  button.classList.add('menu-target')
  menu.setAttribute('aria-label',stash?'贮藏操作':local?'本地更改操作':commit?'提交操作':file?'版本文件操作':tag?'标签操作':'分支操作')

  menu.innerHTML=content
  menu.hidden=false
  menu.scrollTop=0
  const bounds=button.getBoundingClientRect()
  const left=x??bounds.left+20, top=y??bounds.bottom
  menu.style.left=Math.max(5,Math.min(left,innerWidth-menu.offsetWidth-5))+'px'
  menu.style.top=Math.max(5,Math.min(top,innerHeight-menu.offsetHeight-5))+'px'
  menu.querySelector('button:enabled')?.focus({preventScroll:true})
}
function stashMenu(button){
  const i=Number(button.dataset.i)
  const row=state.stashes[i]
  if(!row)return
  const item=kind=>{
    const {label,glyph}=stashActions[kind]
    return btn(kind+'-stash',label+'…',glyph,'plain',
      `role="menuitem" data-i="${i}" title="git stash ${kind}" ${disabled(state.operation||state.conflictCount)}`)
  }
  return `<div class="menu-label cut">${esc(row.ref)} · ${esc(short(row.hash))}</div>`+
    item('pop')+item('apply')+'<div role="separator"></div>'+item('drop')
}
const remoteOf=b=>b.remote
  ? state.remotes?.filter(name=>b.name.startsWith(name+'/')).sort((a,b)=>b.length-a.length)[0]
  : b.upstreamRemote
function updateTargets(b){
  if(!b.remote)return b.upstreamRemote?[b]:[]
  return state.branches.filter(local=>!local.remote&&local.upstreamRemote&&local.upstream===b.name)
}

// A background fetch only updates tracking refs. Leave the log selection,
// open folders and diff alone when the selected history has not changed.
let lastCheck, fetching
function showFetchState(){
  const button=$('references').querySelector('[data-do=fetch]')
  if(!button)return
  const loading=fetching?.root===state.root
  const error=lastCheck?.root===state.root&&lastCheck.error
  button.setAttribute('aria-busy',String(loading))
  button.classList.toggle('fetch-error',!!error&&!loading)
  button.title=button.disabled?'拉取远程分支 · 未配置远端':loading?'正在拉取远程分支…':error?`拉取远程分支失败，点击重试\n${error}`:'拉取远程分支（Fetch），保留本地分支和文件'
}
async function fetchRefs(snapshot,remotes){
  const errors=[]
  for(const remote of remotes){
    if(state!==snapshot||pendingRoute!==undefined)break
    try {await writeChange('fetch',{remote})}
    catch(e){errors.push(`${remote} · ${e.message}`)}
  }
  return errors.join('\n')
}
async function fetchUpdates(ref,automatic=false){
  if(!state?.remotes?.length)return refresh()
  const snapshot=state
  const branch=ref&&state.branches.find(b=>refName(b)===ref)
  const remotes=branch?[remoteOf(branch)]:automatic?
    [...new Set(state.branches.map(b=>b.upstreamRemote).filter(Boolean))]:state.remotes
  if(!remotes.length)return
  const root=snapshot.root
  if(fetching){
    if(automatic)return
    const running=fetching
    const error=await running.done
    if(state!==snapshot||pendingRoute!==undefined)return
    if(root===running.root&&remotes.every(remote=>running.remotes.includes(remote))){
      await refresh()
      toast(error||'已获取远程更新，本地分支保持不变',!!error)
      return
    }
  }
  const done=fetchRefs(snapshot,remotes)
  fetching={root,remotes,done}
  showFetchState()
  const error=await done
  fetching=null
  lastCheck={root,time:Date.now(),error}
  showFetchState()
  if(state!==snapshot||pendingRoute!==undefined)return
  if(!automatic){
    await refresh()
    toast(error||'已获取远程更新，本地分支保持不变',!!error)
    return
  }
  await refreshTracking(snapshot)
}
async function refreshTracking(snapshot){
  if(state!==snapshot||tab!=='history'||pendingRoute!==undefined||document.hidden)return
  if(busy||menuTarget||$('full-diff').open){
    setTimeout(()=>refreshTracking(snapshot).catch(e=>toast(e.message,true)),1000)
    return
  }
  const next=await api('status')
  if(state!==snapshot||pendingRoute!==undefined||tab!=='history'||next.head!==state.head||
    next.branch!==state.branch||next.root!==snapshot.root||document.hidden)return
  if(busy||menuTarget||$('full-diff').open)return refreshTracking(snapshot)
  if(JSON.stringify(state.branches)===JSON.stringify(next.branches))return
  const previous=scopeBranch()?.hash
  state.branches=next.branches
  header()
  const tree=$('ref-tree')
  const closed=new Set([...tree.querySelectorAll('details:not([open])')].map(d=>d.dataset.path))
  const scroll=tree.scrollTop
  renderRefs()
  for(const folder of tree.querySelectorAll('details'))if(closed.has(folder.dataset.path))folder.open=false
  tree.scrollTop=scroll
  if(scope==='all'||previous!==scopeBranch()?.hash)await historyList()
}
function checkRemoteUpdates(){
  if(!state?.remotes?.length||busy||fetching||tab!=='history'||document.hidden||menuTarget||
    $('modal').open||$('full-diff').open||pendingRoute!==undefined)return
  if(lastCheck?.root===state.root&&Date.now()-lastCheck.time<300000)return
  fetchUpdates(null,true).catch(e=>toast(e.message,true))
}
async function updateBranch(ref){
  const item=state.branches.find(b=>refName(b)===ref)
  const targets=item&&updateTargets(item)
  if(!targets?.length)return toast('未找到跟踪此上游的本地分支，请刷新分支列表',true)
  const first=targets[0]
  const local=targets.length===1?`<b>${esc(first.name)}</b>`:
    `<select name="local" aria-label="要更新的本地分支">${targets.map(b=>`<option ${b.current?'selected':''} value="${esc(b.name)}">${esc(b.name)}${b.current?'（当前）':''}</option>`).join('')}</select>`
  const counts=targets.length===1&&first.behind?`<small>上次检查时落后 ${first.behind} 个提交${first.ahead?'，本地与远程已分叉，无法直接快进':''}。</small>`:''
  const answer=await modal('更新分支',`<div class="sync-branches"><span>从</span><b>${esc(first.upstream)}</b><span>更新到</span>${local}</div>
    ${counts}<p>获取上游最新提交，仅允许快进。${targets.length>1?'不会切换当前分支。':first.current?'当前工作区会同步更新。':'不会切换分支或改动当前工作区。'}</p>`,'更新分支')
  if(!answer)return
  const target=targets.length===1?first:targets.find(b=>b.name===answer.local)
  if(!target||pendingRoute!==undefined)return
  if(fetching)await fetching.done
  if(pendingRoute!==undefined)return
  const {name,hash,upstream}=target
  $('notice').textContent=`正在从 ${upstream} 更新 ${name}…`
  $('notice').hidden=false
  const result=await writeChange('updateBranch',{name,hash,upstream})
  await refresh()
  toast(result.updated?`${name} 已更新，拉取了 ${result.count} 个提交`:`${name} 已是最新，无需拉取`)
}

function scopeRows({group,path,folder,list}){
  return detailFiles.filter(f=>f.group===group&&f.list===list&&(!path||(folder?f.path.startsWith(path+'/'):f.path===path)))
}
async function editList(key,b){
  const source=b.dataset.list||''
  const target=key.slice(5)
  const title={create:'新建更改列表',rename:'重命名更改列表',delete:'删除更改列表',move:'移动到更改列表',active:'设置默认移动目标'}[target]
  const data={target,name:source}
  let body
  if(target==='create'||target==='rename'){
    body='<label>列表名称<input name="value" maxlength="100" required autofocus value="'+esc(target==='rename'?source:'')+'"></label>'
  }else if(target==='move'){
    const paths=scopeRows({group:'tracked',list:source,path:b.dataset.path,folder:b.dataset.folder==='true'}).map(f=>f.path)
    const choices=['',...state.changelists.map(l=>l.name)].filter(n=>n!==source)
    data.paths=paths
    body='<label>移动 '+paths.length+' 个文件到<select name="value">'+choices.map(n=>'<option value="'+esc(n)+'" '+(n===state.activeList?'selected':'')+'>'+esc(n||'更改（默认列表）')+'</option>').join('')+'</select></label><div class="preview">'+esc(paths.join('\n'))+'</div>'
  }else body='<strong>'+esc(source||'更改（默认列表）')+'</strong>'
  const answer=await modal(title,body+'<small>'+(target==='delete'?'文件回到默认列表，磁盘内容和暂存状态都保留。':'列表按仓库和文件路径保存在本机，分组不改变 Git 状态。')+'</small>','确定',target==='delete')
  if(!answer)return
  if(target==='create'||target==='move')data.name=answer.value
  if(target==='rename')data.message=answer.value
  Object.assign(state,await writeChange('changeList',data))
  showLocalFiles(currentFile)
  toast('更改列表已更新')
}
function localTarget(button){
  const id=button.closest('[data-group]').dataset.group
  const group=id==='untracked'?'untracked':'tracked'
  const list=group==='tracked'?(id.startsWith('list:')?id.slice(5):''):undefined
  const heading=button.dataset.do==='group'
  const folder=heading||button.matches('summary')
  const path=heading?'':folder?button.parentElement.dataset.path:detailFiles[button.dataset.i]?.path
  if(path===undefined)return
  return {group,path,folder,list,heading}
}
function pathMenu(button){
  const target=localTarget(button)
  if(!target)return
  const {group,path,folder,list,heading}=target
  const files=scopeRows(target)
  const item=(key,label,glyph,inactive=false)=>btn(key,label,glyph,key==='file-op-trash'?'plain risky':'plain',
    `role="menuitem" data-scope="${group}" ${list===undefined?'':'data-list="'+esc(list)+'"'} data-path="${esc(path)}" data-folder="${folder}" ${disabled(inactive||(!['file-op-ours','file-op-theirs'].includes(key)&&(state.operation||state.conflictCount)))}`)
  const lists=item('list-create','新建更改列表…','add')+
    (state.changelists?.length&&files.length?item('list-move','移动到更改列表…','folder'):'')+
    (heading&&list!==state.activeList&&state.changelists?.length?item('list-active','设为默认移动目标…','star'):'')+
    (heading&&list?item('list-rename','重命名列表…','edits')+item('list-delete','删除列表…','trash'):'')
  if(!files.length)return heading&&list?lists:''
  const more=fileActions.menu(files,item)
  if(!folder&&files[0].conflict)return btn('resolve-conflict','标记为已解决…','ok','plain',
    `role="menuitem" data-i="${files[0].index}"`)+more
  const line='<div role="separator"></div>'
  const commit=item('commit-paths','提交…','commit')
  const stash=item('stash-paths','贮藏…','stash',!state.head)
  const stage=item('add-paths','暂存','add',!files.some(f=>f.hasWork))
  if(group==='untracked')return item('track-paths','加入版本控制','files')+stage+line+commit+stash+more
  const rollback=files.some(f=>f.x===' '&&f.y==='A'||f.x==='A'&&f.y===' ')
    ?item('untrack-paths','回滚加入版本控制…','undo'):''
  return commit+line+stage+item('unstage-paths','取消暂存','minus',!files.some(f=>f.hasStaged))+rollback+line+stash+more+line+lists
}
function menuButton(target){
  if(tab==='stashes')return target.closest('#list .item')?.querySelector('[data-do=stash-detail]')
  const row=target.closest('[data-do="log"],[data-do="detail-file"]')
  if(row&&tab==='history')return row
  const branch=target.closest('[data-do="log-ref"][aria-haspopup="menu"]')||target.closest('.gt-tracked')?.querySelector('[data-do=log-ref]')
  if(branch)return branch
  if(tab!=='changes')return
  return target.closest('.group')?.querySelector('[data-do=group]')||target.closest('.local-files summary,[data-do=file]')||
    target.closest('.gt-local')?.querySelector('[data-do="file"]')
}
document.addEventListener('pointerdown',e=>{if(!menu.contains(e.target))closeMenu()},true)
// Blurring a narrow search input scrolls its text after the menu has opened.
// Only close when the actual row moves with its scrolling container.
document.addEventListener('scroll',e=>{
  if(menuTarget&&e.target.contains(menuTarget))closeMenu()
},true)
window.addEventListener('blur',()=>closeMenu())
window.addEventListener('resize',()=>closeMenu())
// One click only changes the log filter. A checkout always requires explicit confirmation.
async function switchBranch(ref){
  if(state.operation||state.conflictCount)return toast('请先在仓库中完成进行中的 Git 操作并解决冲突',true)
  const branches=state.branches
  const target=branches.find(b=>refName(b)===ref)
  if(ref!==undefined && (!target||target.current))return toast(target?.current?'已经在当前分支':'请选择其他本地或远程分支')
  const choices=branches.filter(b=>!b.current)
  if(!choices.length)return toast('没有其他可切换的分支')
  const preferred=target||scopeBranch()
  const options=choices.map(b=>`<option value="${esc(refName(b))}" ${b===preferred?'selected':''}>${b.remote?'远程':'本地'} · ${esc(b.name)}</option>`).join('')
  const prompt=`<div class="switch-from">${icon('branch')}<b>${esc(current())}</b></div>
    <label>目标分支<select id="switch-target" autofocus required name="ref">
      <option value="">选择目标分支</option>${options}
    </select></label>
    <div id="switch-plan"></div>
    <small>${state.changedCount?`当前有 ${state.changedCount} 个文件存在未提交的改动。`:''}切换时会保留可带到目标分支的改动，如有覆盖风险 Git 会停止。</small>`
  const response=modal('切换分支',prompt,'切换')
  const picker=$('switch-target')
  function describe(){
    const branch=choices.find(b=>refName(b)===picker.value)
    $('ok').disabled=!branch
    $('ok').textContent='切换'
    const plan=$('switch-plan')
    if(!branch){plan.replaceChildren();return}
    let fields=''
    if(branch.remote){
      const tracked=branches.filter(b=>!b.remote && b.upstream===branch.name)
      if(tracked.length){
        const available=tracked.filter(b=>!b.current)
        if(!available.length){
          fields='<small>当前分支已跟踪此远程分支。</small>'
          $('ok').disabled=true
        } else {
          fields=`<label>切换到已有跟踪分支<select name="local">${available.map(b=>`<option value="${esc(b.name)}">${esc(b.name)}</option>`).join('')}</select></label>`
        }
      } else {
        const name=branch.name.slice(branch.name.indexOf('/')+1)
        fields=`<label>新建本地跟踪分支<input name="name" required aria-label="新建本地跟踪分支" value="${esc(name)}"></label>`
        $('ok').textContent='创建并切换'
      }
    }
    plan.innerHTML=`<div class="switch-tip"><code>${esc(short(branch.hash))}</code> ${esc(branch.subject)}</div>${fields}`
  }
  picker.onchange=describe
  describe()
  const choice=await response
  if(!choice)return
  const chosen=choices.find(b=>refName(b)===choice.ref)
  if(!chosen)return
  const local=chosen.remote?branches.find(b=>!b.remote&&b.name===choice.local&&b.upstream===chosen.name):chosen
  const name=local?.name||choice.name?.trim()
  if(!name||local?.current)return
  if(!local && branches.some(b=>!b.remote&&b.name===name))return toast('同名本地分支已存在，请选择它或使用其他跟踪分支名',true)
  const targetData=local?{kind:'switch',name,hash:local.hash}:{kind:'track',name,target:chosen.name,hash:chosen.hash}
  await api('action',{...targetData,head:state.head,branch:state.branch})
  scope='refs/heads/'+name
  filter=fileFilter=refSearch=''
  logFilters={}
  await refresh()
  toast('已切换到 '+name)
}
function pickRef(ref,button){
  scope=ref
  document.body.classList.remove('refs-open','focused')
  if(button){
    selectRow($('ref-tree'),button)
    updateRail()
  }else {
    refSearch=''
    refPanel()
  }
  logTools()
  return historyList()
}
async function chooseRef(){
  const choices=[['','HEAD · '+current()],['all','全部分支'],
    ...state.branches.map(b=>[refName(b),(b.remote?'远程':'本地')+' · '+b.name]),...(state.tags||[]).map(t=>['refs/tags/'+t.name,'标签 · '+t.name])]
  const result=await modal('筛选分支或标签',`<select autofocus name="ref" aria-label="日志范围">${choices.map(([key,text])=>`<option value="${esc(key)}" ${scope===key?'selected':''}>${esc(text)}</option>`).join('')}</select><small>仅筛选日志，工作分支保持不变。</small>`,'查看日志')
  if(result)return pickRef(result.ref)
}
async function filterDialog(key) {
  const values={...logFilters,path:fileFilter}
  const field=(id,title,type='text',hint='')=>`<label>${title}<input name="${id}" type="${type}" placeholder="${hint}" value="${esc(values[id]||'')}" maxlength="512"></label>`
  const fields={author:field('author','用户','text','作者姓名或邮箱'),date:field('since','起始日期','date')+field('until','截止日期','date'),path:field('path','路径','text','仓库中的相对文件或目录路径')}
  const extra=`<label><input type="checkbox" name="case" ${logFilters.icase===false?'checked':''}> 区分大小写</label>
    <label><input type="checkbox" name="regex" ${logFilters.regex?'checked':''}> 使用正则表达式</label>`
  const input=await modal('筛选提交',fields[key]||Object.values(fields).join('')+extra,'应用')
  if(!input)return
  if(!fields[key]){input.icase=!input.case;input.regex=!!input.regex;delete input.case}
  if(input.since && input.until && input.until<input.since)return toast('截止日期应不早于起始日期',true)
  if('path' in input){fileFilter=input.path.replace(/\/+$/,'');delete input.path}
  Object.assign(logFilters,input)
  logTools()
  return historyList()
}
async function diffOptions(){
  const wrapped=wrapLines()
  const field=(id,title,on)=>`<label><input type="checkbox" name="${id}" ${on?'checked':''}> ${title}</label>`
  const form=await modal('差异显示选项',`<label>空白处理<select name="spaces">${$('whitespace').innerHTML}</select></label>`+
    field('words','高亮单词',highlightWords)+field('wrap','自动换行',wrapped)+field('full','显示未改动行',fullContext),'应用')
  if(!form)return
  whitespace=form.spaces
  highlightWords=!!form.words
  fullContext=!!form.full
  if(!!form.wrap!==wrapped)wrap=!!form.wrap
  return openDiff(activeDiff.f,activeDiff.hash,true)
}
function jumpToCommit(hash){
  const i=commits.findIndex(c=>c.hash===hash)
  if(i!==-1){
    const b=$('list').querySelector(`[data-do="log"][data-i="${i}"]`)
    revealRow(b)
    return click(b)
  }
  scope='all';fileFilter='';logFilters={};filter=hash
  return showLog()
}
async function copyValue(text,label){
  try {
    await navigator.clipboard.writeText(text)
    toast('已复制'+label)
  } catch {
    const done=modal('复制'+label,`<textarea autofocus readonly aria-label="${esc(label)}">${esc(text)}</textarea><small>使用系统复制快捷键复制选中的内容。</small>`,'完成')
    $('prompt').querySelector('textarea').select()
    await done
  }
}

async function click(b) {
  const key=b.dataset.do, i=Number(b.dataset.i)
  if(key.startsWith('list-'))return editList(key,b)
  if(key.startsWith('file-op-')){
    const files=key==='file-op-patch-apply'?[]:scopeRows({path:b.dataset.path,folder:b.dataset.folder==='true',group:b.dataset.scope,list:b.dataset.list})
    return fileActions.run(key,files)
  }
  if(/^(refs|files)-(open|close)$/.test(key))return toggleTree(key.split('-')[0],key.endsWith('-open'))
  switch(key){
    case 'changes':case 'stashes':case 'history':
      tab=key
      return refresh()
    case 'file':
      selectRow($('list'),b)
      document.body.classList.add('focused')
      if(currentFile===detailFiles[i])return
      return openDiff(detailFiles[i],'')
    case 'group-menu':{
      const button=b.closest('.group').querySelector('[data-do=group]')
      const rect=b.getBoundingClientRect()
      return openMenu(button,rect.right-24,rect.bottom+3)
    }
    case 'group':{
      selectRow($('list'),b)
      if(detailFiles.length)clearPreview()
      const body=b.closest('[data-group]').querySelector('.local-files')
      body.hidden=!body.hidden
      b.setAttribute('aria-expanded',!body.hidden)
      b.querySelector('svg').outerHTML=icon(body.hidden?'right':'expand')
      return
    }
    case 'resolve-conflict':return resolveConflict(detailFiles[i])
    case 'hunk':return changeHunk(Number(b.dataset.hunk))
    case 'commit':return commitChanges()
    case 'track-paths':return changePaths('trackPaths',b)
    case 'untrack-paths':return changePaths('untrackPaths',b)
    case 'add-paths':return changePaths('addPaths',b)
    case 'unstage-paths':return changePaths('unstagePaths',b)
    case 'commit-paths':return changePaths('commitPaths',b)
    case 'stash-paths':return changePaths('stashPaths',b)
    case 'stash-menu':{
      const bounds=b.getBoundingClientRect()
      return openMenu(menuButton(b),bounds.left,bounds.bottom)
    }
    case 'apply-stash':case 'pop-stash':case 'drop-stash':return manageStash(key.split('-')[0],i)
    case 'stash-detail':
      selectRow($('list'),b)
      document.body.classList.add('focused')
      if(detail?.hash===state.stashes[i].hash&&detail.ref===state.stashes[i].ref)return
      return showStash(state.stashes[i])
    case 'exit-compare':return commits[logIndex]?showCommit(commits[logIndex]):historyList()
    case 'flat-branches':flatBranches=!flatBranches;renderRefs();return updateRail()
    case 'log-ref':return pickRef(b.dataset.ref,b)
    case 'checkout-ref':return switchBranch(b.dataset.ref)
    case 'fetch':return fetchUpdates(b.dataset.ref)
    case 'update-branch':return updateBranch(b.dataset.ref)
    case 'history-ref':return pickRef(b.dataset.ref)
    case 'copy-ref':return copyValue(b.dataset.ref.replace(/^refs\/(heads|remotes|tags)\//,''),b.dataset.ref.startsWith('refs/tags/')?'标签名':'分支名')
    case 'ref-drawer':
      document.body.classList.toggle(innerWidth>=1040?'refs-hidden':'refs-open')
      return
    case 'switch-branch':return switchBranch()
    case 'switch-selected':return switchBranch(scope)
    case 'to-head':return pickRef('')
    case 'scope-select':return chooseRef()
    case 'clear-scope':return pickRef('all')
    case 'clear-filters':logFilters={};fileFilter=filter='';logTools();return historyList()
    case 'filter-author':case 'filter-date':case 'filter-path':case 'log-filters':return filterDialog(key.slice(7))
    case 'case':case 'regex':
      if(key==='case')logFilters.icase=logFilters.icase===false
      else logFilters.regex=!logFilters.regex
      logTools();return historyList()
    case 'find-parent':return jumpToCommit(b.dataset.hash)
    case 'reload-log':return refresh()
    case 'flat-files':
      flatFiles=!flatFiles
      b.innerHTML=icon(flatFiles?'tree':'list')
      b.title=flatFiles?'按目录显示':'平铺文件'
      b.setAttribute('aria-label',b.title)
      for(const action of $('intro').querySelectorAll('[data-do^="files-"]'))action.hidden=flatFiles
      return showFiles(detailFiles.indexOf(currentFile))
    case 'zoom-diff':return zoomDiff(!$('full-diff').open)
    case 'close-diff':return zoomDiff(false)
    case 'diff-options':return diffOptions()
    case 'prev-change':return moveChange(-1)
    case 'next-change':return moveChange(1)
    case 'prev-file':return changeFile(-1)
    case 'next-file':return changeFile(1)
    case 'wrap':wrap=!wrapLines();redrawDiff();return
    case 'context':
      fullContext=!fullContext
      return openDiff(activeDiff.f,activeDiff.hash,true)
    case 'back': document.body.classList.remove('focused');return
    case 'refresh':return refresh()
    case 'project': return chooseProject()
    case 'log':
      selectedCommits.clear()
      selectionAnchor=i
      for(const row of $('list').querySelectorAll('.multi-selected'))row.classList.remove('multi-selected')
      logIndex=i
      selectRow($('list'),b)
      document.body.classList.add('focused')
      return showCommit(commits[i])
    case 'more': return historyList(true)
    case 'detail-file':
      selectRow($('intro'),b)
      if(currentFile===detailFiles[i])return
      return openDiff(detailFiles[i],detail.hash)
    case 'copy':return copyValue(b.dataset.hash,'提交 ID')
    case 'file-history':
      zoomDiff(false)
      fileFilter=activeDiff.f.path
      if(tab!=='history')scope=''
      filter=refSearch=''
      logFilters={}
      tab='history'
      return showView()
    case 'split': case 'unified':split=key==='split';redrawDiff();return
    default:return logActions.run(key,b.dataset.tool==='ref'?logActions.context(b.dataset.ref):undefined)
  }
}
async function perform(task) {
  if(busy)return
  busy=true
  document.body.classList.add('busy')
  for(const el of document.querySelectorAll('main,header,nav'))el.inert=true
  try { await task() }
  catch(e) {
    pendingRoute=undefined
    toast(e.message,true)
    if(!state)$('list').innerHTML=empty('无法打开仓库',e.message)
    else await refresh().catch(()=>{})
  } finally {
    busy=false
    document.body.classList.remove('busy')
    for(const el of document.querySelectorAll('main,header,nav'))el.inert=false
    if(pendingRoute!==undefined && state) perform(refresh)
  }
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-do]')
  if(b?.dataset.do==='theme'){
    const root=document.documentElement
    root.dataset.theme=root.dataset.theme==='dark'?'light':'dark'
    try { localStorage.setItem(themeKey,root.dataset.theme) } catch { /* Keep the choice for this panel. */ }
    b.outerHTML=themeButton()
    $('top').querySelector('[data-do=theme]').focus({preventScroll:true})
    return
  }
  const folder=e.target.closest('.file-tree summary')
  if(folder&&!busy){
    selectRow($(tab==='changes'?'list':'intro'),folder)
    clearPreview()
    return
  }
  if(menu.contains(e.target)&&['extra-actions','back-actions'].includes(b?.dataset.do)){
    const rect=menu.getBoundingClientRect()
    menu.innerHTML=logActions.menu(logActions.target(),b.dataset.do==='extra-actions')
    menu.style.left=Math.max(5,Math.min(rect.left,innerWidth-menu.offsetWidth-5))+'px'
    menu.style.top=Math.max(5,Math.min(rect.top,innerHeight-menu.offsetHeight-5))+'px'
    menu.scrollTop=0
    menu.querySelector('button:enabled')?.focus({preventScroll:true})
    return
  }
  if(menu.contains(e.target))closeMenu(true)
  if(document.body.classList.contains('refs-open') && !e.target.closest('#references,[data-do="ref-drawer"]'))document.body.classList.remove('refs-open')
  if(!b || b.disabled)return
  if(b.dataset.do==='cancel')return $('modal').close('cancel')
  if(b.dataset.do==='close-diff')return zoomDiff(false)
  if(busy)return
  if(b.dataset.do==='open-source')return openSource()
  clearTimeout(delay)
  if(b.dataset.do==='log'&&(e.ctrlKey||e.metaKey||e.shiftKey))return Promise.resolve(selectCommits(b,e.shiftKey)).catch(err=>toast(err.message,true))
  if(['detail-file','file','log','log-ref','stash-menu','group-menu','next-file','prev-file','zoom-diff','ref-drawer','context','prev-change','next-change'].includes(b.dataset.do)){
    return click(b).catch(e=>toast(e.message,true))
  }
  perform(()=>click(b))
})
document.addEventListener('dblclick',e=>{
  if(busy)return
  if(e.target.closest('[data-do="detail-file"],[data-do="file"]'))return zoomDiff(true)
  const ref=e.target.closest('[data-do="log-ref"]')?.dataset.ref
  if(ref?.startsWith('refs/heads/')||ref?.startsWith('refs/remotes/'))perform(()=>switchBranch(ref))
})
document.addEventListener('contextmenu',e=>{
  const button=menuButton(e.target)
  if(busy||!button)return
  e.preventDefault()
  openMenu(button,e.clientX,e.clientY)
})
$('full-diff').addEventListener('cancel',e=>{e.preventDefault();zoomDiff(false)})
document.addEventListener('input',({target:t})=>{
  if(t.id==='local-search'){
    localFilter=t.value
    showLocalFiles(currentFile)
    return
  }
  if(t.id==='ref-search'){refSearch=t.value;renderRefs();return}
  if(t.id==='search'){
    filter=t.value
    clearTimeout(delay)
    queryId++
    delay=setTimeout(()=>{historyList().catch(e=>toast(e.message,true))},300)
  }
})
document.addEventListener('change',({target:t})=>{
  if(t.id==='diff-side'&&activeDiff){
    activeDiff.f.staged=t.value==='index'
    return openDiff(activeDiff.f,activeDiff.hash)
  }
  if(t.id==='whitespace'&&activeDiff){
    whitespace=t.value
    openDiff(activeDiff.f,activeDiff.hash,true)
  }
  if(t.id==='words'){highlightWords=t.value==='word';redrawDiff()}
})
document.addEventListener('keydown',e=>{
  if($('modal').open&&e.target.name==='message'&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){
    e.preventDefault()
    if(!e.repeat)$('ok').click()
    return
  }
  if($('modal').open||busy)return
  if(!menu.hidden){
    if(e.key==='Escape'||e.key==='Tab'){e.preventDefault();closeMenu(true)}
    if(e.key==='ArrowUp'||e.key==='ArrowDown'){
      e.preventDefault()
      const items=[...menu.querySelectorAll('button:enabled')]
      if(!items.length)return
      const i=items.indexOf(document.activeElement)+(e.key==='ArrowUp'?-1:1)
      items[(i+items.length)%items.length].focus()
    }
    return
  }
  if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){
    const button=menuButton(e.target)
    if(!button)return
    e.preventDefault()
    return openMenu(button)
  }
  if((e.key==='Delete'||(isMac&&e.key==='Backspace'))&&!e.repeat&&!e.isComposing&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&
    tab==='changes'&&!$('full-diff').open&&e.target.closest('[data-group="untracked"]')){
    const row=menuButton(e.target)
    if(!row||state.operation||state.conflictCount)return
    if(e.key==='Backspace'&&(row!==document.activeElement||row.isContentEditable))return
    e.preventDefault()
    const target=localTarget(row)
    if(target)return perform(()=>fileActions.run('file-op-trash',scopeRows(target)))
    return
  }
  if(tab==='changes'&&!$('full-diff').open&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){
    e.preventDefault()
    if(!e.repeat)$('tools').querySelector('[data-do="commit"]')?.click()
    return
  }
  if(e.key==='Escape'&&!$('full-diff').open){
      document.body.classList.remove('focused','refs-open')
  }
  if(e.target.matches('textarea,input'))return
  const hasDiff=currentFile && $('diff').getClientRects().length>0
  if(hasDiff&&!e.altKey&&!e.shiftKey&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='d'){
    e.preventDefault()
    if(!e.repeat)zoomDiff(!$('full-diff').open)
    return
  }
  if(e.key==='F4'&&hasDiff&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey){
    e.preventDefault()
    if(!e.repeat)openSource()
    return
  }
  if(e.target.matches('select'))return
  if(e.key==='F7'&&hasDiff&&activeDiff){e.preventDefault();moveChange(e.shiftKey?-1:1)}
  if(!e.altKey && !e.metaKey && !e.ctrlKey && ['ArrowUp','ArrowDown'].includes(e.key)){
    const type=e.target.closest('button')?.dataset.do
    if(!['log','detail-file','log-ref','file','stash-detail'].includes(type))return
    const visible=Array.from(document.querySelectorAll(`[data-do="${type}"]`)).filter(b=>b.getClientRects().length)
    const next=visible[visible.indexOf(e.target.closest('button'))+(e.key==='ArrowDown'?1:-1)]
    if(next){e.preventDefault();next.focus();next.click()}
  }
})

const fileActions=createFileActions({api,writeChange,modal,esc,toast,refresh,copyValue,getState:()=>state,icon,isMac})
const logActions=createLogActions({
  get:()=>({state,commits,scope,fileFilter}),api,writeChange,modal,esc,short,toast,btn,refresh,copyValue,refName,remoteOf,updateTargets,openCommitLink,
  showComparison,goTo:jumpToCommit,switchBranch,renderTools:updateRail,favorite,
  changing:()=>pendingRoute!==undefined,
  resetView(ref){scope=ref;fileFilter=filter=refSearch='';logFilters={}},
  fileLog(path){fileFilter=path;filter='';logFilters={};return showLog()},
  async preference(group,ref){
    const b=state.branches.find(row=>refName(row)===ref)
    const value=group==='favorites'?!favorite(b):!state.bookmarks?.includes(ref)
    const updated=await writeChange('logPreference',{target:group,ref,enabled:value})
    Object.assign(state,updated)
    renderRefs()
    updateRail()
    if(group==='bookmarks'){
      const button=[...$('list').querySelectorAll('[data-do=log]')].find(el=>el.dataset.hash===ref)
      if(value)button?.querySelector('.subject')?.insertAdjacentHTML('beforebegin','<span class="bookmarked" title="已加书签">★</span>')
      else button?.querySelector('.bookmarked')?.remove()
    }
    toast((value?'已添加':'已取消')+(group==='favorites'?'收藏':'书签'))
  }
})
wireLayout()
onNavigate(url=>{
  if(typeof url!=='string')return
  const match=/^\/project\/([a-f0-9]{24})$/.exec(url)
  if(!match && url!=='/')return
  pendingRoute=match?.[1] || ''
  if(!busy)perform(refresh)
})
perform(async () => {
  const entry=document.documentElement.dataset.entry
  await refresh(await invoke('git_read',{op:'projects',data:{entry}}))
})
window.addEventListener('focus',followProject)
document.addEventListener('visibilitychange',followProject)
setInterval(followProject,4000)
setInterval(checkRemoteUpdates,15000)
document.addEventListener('visibilitychange',checkRemoteUpdates)
