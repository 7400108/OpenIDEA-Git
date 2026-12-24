const esc = text => String(text ?? '').replace(/[&<>"']/g, ch => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[ch])

const paths = {
  arrow:'M7 5l5 5-5 5',
  image:'M4 2h12q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V4q0-2 2-2zM2 14l5-5 4 4 2-2 5 5M14 6.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
  data:'M3 5a7 3 0 1 1 14 0 7 3 0 1 1-14 0v10a7 3 0 0 0 14 0V5M3 10a7 3 0 0 0 14 0',
  config:'M2 5h6m5 0h5M2 15h3m5 0h8M8 5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M5 15a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0',
  head:'M1 10h6m6 0h6M7 10a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  branch:'M5 7v6m0 0c0-4 10-1 10-6M2.5 4.5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M2.5 15.5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M12.5 4.5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0',
  local:'M2 5q0-2 2-2h12q2 0 2 2v7q0 2-2 2H4q-2 0-2-2zM10 14v3m-4 0h8',
  remote:'M6 16a4.5 4.5 0 0 1-.6-9 5.5 5.5 0 0 1 10.7 1.3A4 4 0 0 1 15 16z',
  tag:'M11 3h5a1 1 0 0 1 1 1v5l-7.8 7.8a1.8 1.8 0 0 1-2.6 0l-3.4-3.4a1.8 1.8 0 0 1 0-2.6zM13.5 6.5h.1',
  star:'M10 2.2l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4-3.9-3.8 5.4-.8z',
  java:'M3 3h12v6a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5zM15 3h1.5a2 2 0 0 1 0 4H15M2 17h15',
  css:'M3 2h14l-1.5 14-5.5 2-5.5-2zM6 6h8l-.9 7-3.1 1-3.1-1-.2-1.4M6.4 9.5h7',
  package:'M10 1.5 18 6v8l-8 4.5L2 14V6zM2 6l8 4.5L18 6M10 10.5v8M6 4l8 4.5v3',
  lock:'M9 17H3V5l4-4h7v7M3 5h4V1M10 13h8v5h-8zM12 13v-2a2 2 0 0 1 4 0v2',
  code:'M7 5l-5 5 5 5m6-10 5 5-5 5m-2-12-2 14',
  file:'M4 2h8l4 4v12H4zM12 2v5h4M7 10h6M7 13h4'
}
function glyph(kind) {
  if(kind==='folder')return '<svg class="gt-folder" aria-hidden="true" viewBox="0 0 20 20">'+
    '<path fill="currentColor" d="M1 5a2 2 0 0 1 2-2h4l2.2 2H17a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2Z"/>'+
    '<rect fill="#f3fcff" x="2" y="6" width="16" height="8" rx="1"/>'+
    '<rect class="folder-front" x="1" y="7" width="18" height="10" rx="2"/></svg>'
  return `<svg class="gt-${kind}" aria-hidden="true" viewBox="0 0 20 20" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="${paths[kind]}"/></svg>`
}
function fileIcon(name) {
  const ext=name.slice(name.lastIndexOf('.')+1).toLowerCase()
  if (ext==='java') return glyph('java')
  if (['png','svg','jpg','jpeg','webp','ico','gif','avif','heic'].includes(ext))return glyph('image')
  if (['db','sql','sqlite'].includes(ext))return glyph('data')
  if (['yml','yaml','ini','toml','properties','gitignore','env'].includes(ext))return glyph('config')
  if (['kt','py','go','rs','md','vue','swift','dart','sh','rb','php'].includes(ext)){
    const label={swift:'Sw',dart:'Da',php:'P',vue:'V'}[ext]||ext.toUpperCase()
    return `<span class="gt-lang gt-${ext}" aria-hidden="true">${label}</span>`
  }
  if (ext==='css'||ext==='wxss') return glyph('css')
  if (name==='package.json') return glyph('package')
  if (name==='package-lock.json') return glyph('lock')
  if (ext==='json') return '<span class="gt-json" aria-hidden="true">{}</span>'
  if (ext==='tsx'||ext==='jsx') {
    return '<svg class="gt-jsx" aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor"><circle cx="10" cy="10" r="1.2" fill="currentColor"/>'+
      [0,60,120].map(angle=>`<ellipse cx="10" cy="10" rx="9" ry="3.6" transform="rotate(${angle} 10 10)"/>`).join('')+'</svg>'
  }
  if (['js','mjs','cjs'].includes(ext)) return '<span class="gt-js" aria-hidden="true">JS</span>'
  if (['ts','mts','cts'].includes(ext)) return '<span class="gt-ts" aria-hidden="true">TS</span>'
  return glyph(['html','xml','wxml','jsx','scss','less','h','cpp','c','cs'].includes(ext)?'code':'file')
}

const order = new Intl.Collator('zh-CN', { numeric:true, sensitivity:'base' })
const label = name => `<span class="gt-label" dir="auto">${esc(name)}</span>`
const note = text => `<span class="gt-note">${text}</span>`
const folder = name => ({ name, rank:2, dirs:new Map(), leaves:[], count:0 })

// Keep separate lists for folders and leaves. A commit can replace a file
// with a directory of the same name and both entries need to stay selectable.
function group(title, items, leaf, {files=false,local=false,branch='',icon='folder',flat=false}={}) {
  const root=folder(title)
  for (const item of items) {
    const parts=flat?[item.path]:item.path.split('/')
    const name=parts.pop()
    let node=root
    node.count++
    for(const part of parts) {
      if (!node.dirs.has(part)) node.dirs.set(part,folder(part))
      node=node.dirs.get(part)
      node.count++
      if(item.current) node.rank=0
    }
    node.leaves.push({...item,name})
  }
  function render(node, depth, parent='') {
    let name=node.name
    // A local folder is an action target even if it contains a single subfolder.
    while (files && !local && node!==root && !node.leaves.length && node.dirs.size===1) {
      node=node.dirs.values().next().value
      name+='/'+node.name
    }
    const children=[...node.dirs.values(),...node.leaves]
    children.sort((a,b)=>a.rank-b.rank || order.compare(a.name,b.name))
    // In local changes the root is a display label, never part of a Git path.
    const path=local && node===root?'':parent?parent+'/'+name:name
    const rows=children.map(child=>child.dirs ? render(child,depth+1,path) : leaf(child,depth+1)).join('')
    if(depth<0)return rows
    const count=files ? note(node.count+'<span> 个文件</span>') : node===root?note(node.count):''
    const suffix=local && node===root && branch ? glyph('branch')+note(esc(branch)) : ''
    const menu=local?' aria-haspopup="menu"':''
    const hint=local?(path||name)+'\n右键查看操作':name
    return `<details open data-path="${esc(path)}"><summary style="--level:${depth}" title="${esc(hint)}"${menu}>${glyph('arrow')}${glyph(node===root?icon:'folder')}${label(name)}${count}${suffix}</summary>${rows}</details>`
  }
  return render(root,title?0:-1)
}

export function syncBadges(branch,ref) {
  if(!branch?.upstream || branch.remote || !branch.upstreamRemote)return ''
  const {name,upstream,ahead,behind}=branch
  if(branch.upstreamMissing)return `<span class="gt-missing" title="找不到上游分支 ${esc(upstream)}">上游失效</span>`
  if(!ahead && !behind)return ''
  const pull=esc(`更新分支 ${name} · 落后 ${upstream} ${behind} 个提交（未更新）`)
  const aheadLabel=esc(`${name} 有 ${ahead} 个提交未推送到 ${upstream}`)
  return (behind>0?`<button class="gt-pull" data-do="update-branch" data-ref="${esc(ref)}" title="${pull}" aria-label="${pull}">↙${esc(behind)}</button>`:'')+
    (ahead>0?`<span class="gt-ahead" title="${aheadLabel}" aria-label="${aheadLabel}">↗${esc(ahead)}</span>`:'')
}

export function refTree(branches, tags=[], scope='all', search='',flat=false) {
  const query=search.trim().toLowerCase()
  const matches=name=>name.toLowerCase().includes(query)
  function leaf({name,ref,icon,current,branch}, depth=0) {
    const active=scope===ref
    const text=ref===''?'<span class="gt-label">HEAD<span>（当前分支）</span></span>':label(name)
    const button=`<button class="gt-leaf${active?' active':''}" data-do="log-ref" data-ref="${esc(ref)}" aria-pressed="${active}" style="--level:${depth}" title="${esc(ref && ref!=='all' ? ref : name)}"${current?' aria-current="true"':''}>`+
      glyph(icon)+text+(current?note('当前'):'')+'</button>'
    const badges=syncBadges(branch,ref)
    return badges?`<div class="gt-tracked">${button}<div class="gt-sync">${badges}</div></div>`:button
  }
  const local=[], remote=[], labels=[]
  for(const branch of branches) {
    const {name,current}=branch
    if(!matches(name)) continue
    const main=branch.favorite??/^(main|master)$/.test(branch.remote ? name.slice(name.indexOf('/')+1) : name)
    const ref=(branch.remote?'refs/remotes/':'refs/heads/')+name
    const list=branch.remote ? remote : local
    list.push({path:name, ref, branch, current, rank:current?0:main?1:3, icon:main&&!current?'star':'branch'})
  }
  for(const tag of tags) {
    if(matches(tag.name)) labels.push({path:tag.name,ref:'refs/tags/'+tag.name,rank:3,icon:'tag'})
  }
  const head='HEAD（当前分支）', all='全部分支'
  const shortcuts=(matches(head)?leaf({name:head,ref:'',icon:'head'}):'')+
    (matches(all)?leaf({name:all,ref:'all',icon:'branch'}):'')
  let html=shortcuts ? `<div class="gt-shortcuts">${shortcuts}</div>` : ''
  if(local.length)html+=group('本地',local,leaf,{icon:'local',flat})
  if(remote.length)html+=group('远程',remote,leaf,{icon:'remote',flat})
  if(labels.length)html+=group('标签',labels,leaf,{icon:'tag',flat})
  return `<div class="git-tree ref-tree">${html||'<div class="gt-empty">没有匹配的分支或标签</div>'}</div>`
}

// Both sides of a partially staged file share one row. Preview its worktree first.
export function changeRows(files) {
  const tracked=[],untracked=[]
  for (const f of files) {
    const fresh=f.x==='?'
    const hasStaged=!f.conflict && !fresh && f.x!==' '
    const hasWork=fresh || !!f.conflict || f.y!==' '
    const staged=hasStaged && !hasWork
    const mark=f.conflict?'U':fresh?'?':staged?f.x:f.y
    const rows=fresh?untracked:tracked
    rows.push({...f,group:fresh?'untracked':'tracked',mark,hasStaged,hasWork,staged})
  }
  return tracked.concat(untracked).map((row,index)=>({...row,index}))
}

export function fileTree(files, repoName, selectedIndex=-1, {local=false,branch=''}={}) {
  const entries=files.map((f,index)=>({...f,index:local?f.index:index,rank:3}))
  const html=group(repoName,entries,(file,depth)=>{
    const {name,oldPath,path,index}=file
    const active=index===selectedIndex
    let title=oldPath ? oldPath+' → '+path : path
    const status=local?file.mark:file.status
    let suffix=file.untracked?note('未跟踪'):''
    if(local){
      const staged=file.hasStaged||file.staged
      const badge=file.conflict?'冲突':staged?(file.hasWork?'部分暂存':'已暂存'):''
      const state=badge||(file.group==='untracked'?'未跟踪':'未暂存')
      const change={M:'修改',A:'新增',D:'删除',R:'改名',C:'复制',T:'类型变更'}[status]
      title+='\n'+state+(change?' · '+change:'')+' · 右键查看操作'
      suffix=badge?`<span class="gt-stage"${file.hasWork?' data-work':''}>${badge}</span>`:''
    }
    const menu=local?' aria-haspopup="menu"':''
    const button=`<button class="gt-leaf${active?' active':''}" data-do="${local?'file':'detail-file'}" data-i="${esc(index)}" data-status="${esc(status)}" aria-pressed="${active}" style="--level:${depth}" title="${esc(title)}"${menu}>${fileIcon(name)}${label(name)}${suffix}</button>`
    return local?`<div class="gt-local">${button}</div>`:button
  },{files:true,local,branch})
  return `<div class="git-tree file-tree${local?' local-tree':''}">${html}</div>`
}
