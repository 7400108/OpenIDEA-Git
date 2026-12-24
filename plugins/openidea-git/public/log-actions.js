import { createMultiLog } from './multi-log.js'

export function createLogActions(ui) {
  const {get,api,writeChange,modal,esc,short,toast,btn,refresh,copyValue,refName,remoteOf,updateTargets,showComparison,goTo,resetView}=ui
  const $=id=>document.getElementById(id)
  const separator='<div role="separator"></div>'
  const select=(name,label,rows,value)=>`<label>${label}<select name="${name}" required>${rows.map(([key,title])=>`<option ${key===value?'selected':''} value="${esc(key)}">${esc(title)}</option>`).join('')}</select></label>`
  const field=(name,label,value='',placeholder='')=>`<label>${label}<input name="${name}" value="${esc(value)}" placeholder="${esc(placeholder)}" required autocomplete="off" spellcheck="false"></label>`
  const note=(label,value='',required=false)=>`<label>${label}<textarea name="message" maxlength="20000" rows="4" ${required?'required':''}>${esc(value)}</textarea></label>`
  const checkbox=(name,label,checked=false)=>`<label><input type="checkbox" name="${name}" ${checked?'checked':''}> ${label}</label>`
  const summary=t=>`<div class="log-target">${t.hash?`<code>${esc(short(t.hash))}</code>`:''}<strong>${esc(t.name||t.subject)}</strong></div>`
  const options=items=>items.map(x=>[x,x])
  const remoteSelect=preferred=>select('remote','远端',options(get().state.remotes),preferred||'origin')
  const opLabel={'cherry-pick':'拣选',revert:'回退',merge:'合并',rebase:'变基'}
  const item=(key,label,glyph,disabled=false,ref='',danger=false)=>btn(key,label,glyph,'plain'+(danger?' risky':''),`role="menuitem" data-ref="${esc(ref)}" ${disabled?'disabled':''}`)
  const danger=(key,label,disabled=false)=>item(key,label,'trash',disabled,'',true)
  let target,marked
  const multi=createMultiLog({api,writeChange,modal,esc,short,copyValue,showComparison,perform,item})
  function context(ref){
    const {state:s}=get()
    if(ref?.startsWith('refs/tags/')){
      const tag=s.tags.find(t=>'refs/tags/'+t.name===ref)
      return tag&&{...tag,type:'tag',ref}
    }
    const b=s.branches.find(x=>ref?refName(x)===ref:x.current)
    if(b)return {...b,type:'branch',ref:refName(b),favorite:ui.favorite(b)}
    if(!ref&&s.head)return {hash:s.head,name:'HEAD',type:'commit'}
  }
  function controls(t){
    const {state:s}=get()
    const local=t?.type==='branch'&&!t.remote
    const canUpdate=t?.type==='branch'&&updateTargets(t).length
    return [
      ['new-branch','新建分支','add',!t],
      ['update-branch','更新选中分支','pull',!canUpdate],
      ['delete-selected',t?.type==='tag'?'删除标签':'删除分支','trash',!t||t.type==='commit'||t.current],
      ['favorite-ref',t?.favorite?'取消收藏':'收藏分支','star',t?.type!=='branch'],
      ['new-tag','新建标签','tag',!t],
      ['push-branch','推送选中分支','pop',!local||!s.remotes.length],
      ['manage-remotes','管理远程仓库','remote',false]
    ]
  }
  const showTitle=t=>`<div class="menu-label cut" title="${esc(t.name||t.subject)}">${t.type==='commit'?`<code>${short(t.hash)}</code> · `:''}${esc(t.name||t.subject)}</div>`
  function menu(t,more=false){
    if(!t)return ''
    target=t
    if(t.type==='multi')return multi.menu(t.rows)
    const {state:s,commits,fileFilter}=get()
    const {ref,name,hash}=t
    const entry=(key,label,glyph,off=false)=>item(key,label,glyph,off,ref)
    const newRefs=entry('new-branch','从此处新建分支…','branch')+entry('new-tag','新建标签…','tag')
    const compare=entry('compare-head','与当前分支比较','compare',!s.head||hash===s.head)+entry('compare-local','与工作区比较','panel')
    const compareRef=entry('compare-ref','与其他分支或标签比较…','compare')
    const history=entry('history-ref','查看提交历史','history')+entry('copy-ref',t.type==='tag'?'复制标签名':'复制分支名','copy')
    const extra=entry('extra-actions','更多操作','right')
    const back=entry('back-actions','返回','left')+separator
    const title=showTitle(t)
    const isHead=hash===s.head
    if(t.type==='commit'){
      const focus=marked?.root===s.root&&marked.hash!==hash
      const branches=s.branches.filter(b=>b.hash===hash&&!b.current)
      if(more)return title+back+
        entry('copy-subject','复制提交标题','copy')+entry('copy-message','复制完整提交说明','copy')+
        entry('browse-tree','浏览此版本的仓库…','folder')+entry('export-patch','创建补丁…','files')+
        (fileFilter?entry('file-at-commit','查看此版本的文件…','source'):'')+
        entry('open-web','在浏览器中打开提交…','source',!s.remotes.length)+
        entry('bookmark-commit',s.bookmarks?.includes(hash)?'取消提交书签':'添加提交书签','star')+separator+
        compareRef+entry('go-parent','转到父提交','up',!t.parents?.length)+entry('go-child','转到子提交','down',!commits.some(c=>c.parents?.includes(hash)))+
        (branches.length?entry('checkout-at','切换到此处的分支…','branch'):'')+separator+
        entry('push-until','推送到此提交…','pop',!s.branch||!s.remotes.length)+entry('rebase-onto','将当前分支变基到此处…','rebase',!s.branch||isHead)+
        entry('interactive-rebase','从此处交互式变基…','rebase',!s.branch)+entry('fixup-commit','创建修正提交（Fixup）…','commit')+entry('squash-into','创建压缩提交（Squash）…','commit')+
        entry('squash-commits','从此处到 HEAD 压缩为一次提交…','commit',isHead||!s.branch)+
        danger('drop-commit','丢弃此提交…',!s.branch||!t.parents?.length)
      return title+entry('copy-hash','复制提交 ID','copy')+entry('show-message','查看完整提交说明…','files')+separator+
        newRefs+entry('cherry-pick','拣选提交（Cherry-pick）…','pick',isHead)+
        entry('checkout-commit','检出此版本…','branch',isHead&&!s.branch)+separator+
        entry('reset-commit','重置当前分支到此处…','reset',!s.head)+
        entry('revert-commit','回退提交（Revert）…','undo',!s.head)+
        entry('undo-commit','撤销最近一次提交…','left',!isHead||!s.branch||!t.parents?.length)+
        entry('reword-commit','编辑提交说明…','edits',!s.branch)+separator+
        compare+entry('mark-compare',focus?'与 '+short(marked.hash)+' 比较':marked?.hash===hash?'取消比较起点':'选作比较起点','compare')+
        extra
    }
    if(t.type==='tag')return title+
      entry('checkout-commit','检出标签…','branch')+entry('new-branch','从标签新建分支…','add')+
      compare+compareRef+entry('merge-ref','合并标签到当前分支…','merge',!s.branch||isHead)+separator+
      history+entry('tag-info','标签详情…','tag')+entry('push-tag','推送标签…','pop',!s.remotes.length)+separator+
      danger('delete-tag','删除本地标签…')+danger('delete-remote-tag','删除远程标签…',!s.remotes.length)
    const targets=updateTargets(t)
    const tracked=t.remote&&targets.length
    const remote=remoteOf(t)
    const upstream=entry('set-upstream','设置跟踪分支…','branch',!s.branches.some(b=>b.remote))+
      (t.upstream?entry('unset-upstream','取消跟踪上游…','minus'):'')
    const merge=entry('merge-ref','合并到当前分支…','merge',!s.branch||isHead)+
      entry('rebase-ref','将当前分支变基到此处…','rebase',!s.branch||isHead)
    const favorite=entry('favorite-ref',t.favorite?'取消收藏':'添加到收藏','star')
    if(more)return title+back+favorite+compareRef+
      (!t.remote?upstream:entry('pull-merge','拉取到当前分支并合并…','merge',!s.branch)+entry('pull-rebase','拉取到当前分支并变基…','rebase',!s.branch))+
      (t.current?entry('compare-local','与工作区比较','panel'):'')+
      (!t.remote&&!t.current&&t.upstreamRemote?entry('switch-update','更新并切换分支…','pull'):'')+
      (!t.remote&&!t.current&&s.branch?entry('switch-rebase','切换并变基到当前分支…','rebase'):'')+
      separator+entry('manage-remotes','管理远程仓库…','remote')+entry('copy-hash','复制提交 ID','copy')
    const count=targets.length===1&&targets[0].behind
    return title+entry('checkout-ref',t.current?'已在当前分支':t.remote&&!tracked?'跟踪并切换…':'切换到此分支…','branch',t.current)+
      (targets.length?entry('update-branch',`更新分支…${count?`<span class="count">↙${count}</span>`:''}`,'pull'):
        !t.remote?entry('set-upstream','设置跟踪分支…','branch',!s.branches.some(b=>b.remote)):'')+
      (remote?entry('fetch','拉取远程分支','fetch'):'')+
      (!t.remote?entry('push-branch','推送分支…','pop',!s.remotes.length):'')+
      separator+newRefs+(!t.remote?entry('rename-branch','重命名分支…','edits'):'')+
      (!t.current?danger('delete-branch',t.remote?'删除远程分支…':'删除分支…'):'')+separator+
      (!t.current?compare+merge:'')+history+extra
  }

  // Keep all writes tied to the row and project for which confirmation was shown.
  async function perform(kind,data,done,scope){
    if(ui.changing())throw new Error('项目正在切换，已取消操作')
    const value=await writeChange(kind,data)
    if(value.restore)lastDeleted={root:get().state.root,stamp:value.restore,t:get().state.branches.find(b=>!b.remote&&b.name===data.name&&kind==='deleteBranch')||{name:data.name,hash:data.hash}}
    if(scope!==undefined)resetView(scope)
    await refresh()
    toast(typeof done==='function'?done(value):done)
    return value
  }
  async function confirmName(title,body,name,verb){
    const answer=await modal(title,body+field('confirm','输入完整名称以确认','',name),verb,true)
    if(!answer)return false
    if(answer.confirm!==name){toast('输入的名称不匹配，未执行操作',true);return false}
    return true
  }
  async function create(t,tag){
    const answer=await modal(tag?'新建标签':'新建分支',summary(t)+field('name',tag?'标签名称':'分支名称','',tag?'v1.0.0':'codex/功能名称')+
      (tag?note('标签说明（可选）')+'<small>留空创建轻量标签，填写后创建附注标签。标签仅创建在本地。</small>':
        checkbox('checkout','创建后切换到新分支')),'创建')
    if(!answer)return
    const name=answer.name.trim(),hash=t.hash
    if(tag)return perform('createTag',{name,hash,message:answer.message.trim()},'已创建标签 '+name)
    return perform('createBranch',{name,hash,checkout:!!answer.checkout},'已创建分支 '+name,answer.checkout?'refs/heads/'+name:undefined)
  }
  async function deleteRef(t){
    const {name,hash}=t
    if(t.type==='tag'){
      if(await modal('删除本地标签',summary(t)+'<p>仅删除本地标签，远程标签和提交保持不变。</p>','删除标签',true))
        return perform('deleteTag',{name,hash,tagObject:t.object},'已删除标签 '+name)
      return
    }
    if(t.current)return toast('无法删除当前分支，请先切换分支',true)
    const branch=summary(t)+'<small>仓库 · '+esc(get().state.root)+'</small>'
    if(t.remote){
      const remote=remoteOf(t)
      if(!remote)return toast('找不到此分支对应的远端，请刷新后重试',true)
      if(await modal('删除远程分支',branch+'<p>将从远端 <b>'+esc(remote)+'</b> 删除此分支，影响所有协作者。本地分支保留。</p>','删除远程分支',true))
        return perform('deleteRemoteBranch',{remote,name,hash,confirm:name},'已删除远程分支 '+name)
      return
    }
    if(!await modal('删除分支',branch+'<p>仅删除此本地分支，远程分支保留。</p>','删除分支',true))return
    try {await perform('deleteBranch',{name,hash},'已删除本地分支 '+name)}
    catch(error){
      if(!error.message.includes('尚未合并'))throw error
      if(await modal('此分支尚未合并',branch+'<p>强制删除可能导致此分支的独有提交无法找回。请确认已备份所需提交。</p>','强制删除',true))
        return perform('deleteBranch',{name,hash,force:true,confirm:name},'已强制删除本地分支 '+name)
    }
  }
  async function manageRemote(){
    const {remotes}=await writeChange('listRemotes')
    const choices=remotes.map(r=>[r.name,r.name+' · '+r.url])
    const value=await modal('管理远程仓库',select('selected','远程仓库',[...choices,['','添加远程仓库…']])+
      (choices.length?select('mode','操作',[['setRemoteUrl','修改获取地址'],['renameRemote','重命名'],['removeRemote','移除远端']]):''),'下一步')
    if(!value)return
    const old=remotes.find(r=>r.name===value.selected)
    if(!old){
      const a=await modal('添加远程仓库',field('name','远端名称',remotes.length?'':'origin')+field('url','仓库地址','','https:// 或 git@host:路径'),'添加')
      if(a)return perform('addRemote',a,'已添加远端 '+a.name)
      return
    }
    const {name,stamp}=old, head=`<b>${esc(name)}</b><small>${esc(old.url)}</small>`
    if(value.mode==='removeRemote'){
      if(await confirmName('移除远端',head+'<p>会移除本地的远端配置与跟踪引用。服务器仓库不受影响。</p>',name,'移除'))
        return perform('removeRemote',{name,stamp,confirm:name},'已移除远端 '+name)
      return
    }
    const rename=value.mode==='renameRemote'
    const answer=await modal(rename?'重命名远端':'修改远端地址',head+(rename?field('target','新名称',name):field('url','新地址','','请输入不含密码或令牌的完整地址')),'保存')
    if(answer)return perform(value.mode,{name,stamp,...answer},'远端配置已更新')
  }
  async function remoteTag(t,deleting){
    const {name,hash,object:tagObject}=t
    const answer=await modal(deleting?'删除远程标签':'推送标签',summary(t)+remoteSelect()+
      `<small>${deleting?'保留本地标签，删除所选远端的对应标签。':'推送此标签及关联提交。不会覆盖同名标签。'}</small>`,deleting?'下一步':'推送',deleting)
    if(!answer)return
    const remote=answer.remote,confirm=remote+'/'+name
    if(deleting&&!await confirmName('确认删除远程标签',`<b>${esc(confirm)}</b><p>此操作会影响所有协作者。</p>`,confirm,'删除远程标签'))return
    return perform(deleting?'deleteRemoteTag':'pushTag',{remote,hash,name,tagObject,confirm},(deleting?'已删除远程标签 ':'已推送标签 ')+confirm)
  }
  async function push(branch,until){
    const {name,hash,upstream,upstreamRemote,upstreamSource}=branch
    const answer=await modal('推送分支',summary(until||branch)+remoteSelect(upstreamRemote)+
      field('target','远程目标分支',upstreamSource?.replace(/^refs\/heads\//,'')||name)+
      (until?'':checkbox('track','设为此分支的上游',!upstream)),'预览推送')
    if(!answer)return
    const data={name,hash,upstream,remote:answer.remote,target:answer.target.trim(),track:!!answer.track,...(until?{until:until.hash}:{})}
    const {total,log,tracked,targetHash}=await writeChange('previewBranchPush',data)
    const confirm=data.remote+'/'+data.target
    if(!await modal('确认推送',`<b>${esc(until?short(until.hash):name)} → ${esc(confirm)}</b>
      <small>${tracked?'已有跟踪引用':'未找到本地跟踪引用'} · 预计 ${total} 个提交。远端拒绝非快进时会停止。</small>`+
      (log?`<div class="preview">${esc(log)}</div>`:''),'推送'))return
    return perform('pushBranch',{...data,targetHash,confirm},'已推送到 '+confirm)
  }
  async function integrate(t,rebase,fetch){
    const {state:s}=get()
    const verb=rebase?'变基':'合并'
    const answer=await modal((fetch?'拉取并':'')+verb,summary(t)+`<p>当前分支 <b>${esc(s.branch)}</b></p>`+
      (rebase?'<p>将当前分支的本地提交重放到目标之上，会改变提交 ID。请先确认这些提交未被他人使用。</p>':
        select('mode','合并方式',[['merge','默认 · 允许快进'],['ff-only','仅快进'],['no-ff','创建合并提交'],['squash','压缩合并 · 仅暂存结果']])+note('合并说明（自动创建合并提交时使用）'))+
      (fetch?'<small>将先获取指定远程分支，使用其最新提交。</small>':''),verb,rebase)
    if(answer)return perform(rebase?'rebaseRef':'mergeRef',{ref:t.ref,hash:t.hash,mode:rebase?'rebase':answer.mode,
      message:answer.message?.trim(),fetch,remote:remoteOf(t)},r=>r.squashed?'压缩结果已暂存，请检查并提交':r.updated?verb+'已完成':'已是最新', '')
  }
  async function reset(t){
    const {state:s}=get()
    const {stamp,commits,tracked,staged,untracked}=await writeChange('previewReset',{hash:t.hash})
    const modes=[
      ['soft','软重置 · Soft','只移动分支指针，保留暂存区和工作区。'],
      ['mixed','混合重置 · Mixed','重置暂存区，保留磁盘文件。改动将转为未暂存。'],
      ['hard','硬重置 · Hard','将暂存区和已跟踪文件恢复为目标版本，未提交的改动可能永久丢失。'],
      ['keep','保留本地改动 · Keep','保留不冲突的本地改动，冲突时停止。']
    ]
    const done=modal('重置当前分支到此处',`<small>${esc(s.branch||'分离 HEAD')} · 将移出当前历史 ${commits} 个提交</small>`+
      summary(t)+select('mode','重置方式',modes,'mixed')+`<p id="mode-tip"></p>
      <small>已跟踪改动 ${tracked} 个 · 已暂存 ${staged} 个 · 未跟踪 ${untracked} 个</small>`,'重置',true)
    const input=$('prompt').querySelector('select')
    input.onchange=()=>{$('mode-tip').textContent=modes[input.selectedIndex][2];$('ok').textContent=input.value==='hard'?'下一步':'重置'}
    input.onchange()
    const answer=await done
    if(!answer)return
    const {hash}=t,mode=answer.mode
    if(mode==='hard'&&!await confirmName('确认硬重置',summary(t)+`<p>将丢弃已跟踪文件的未提交改动。请输入目标提交号 <b>${short(hash)}</b>。</p>`,short(hash),'硬重置'))return
    return perform('resetCommit',{hash,mode,stamp,...(mode==='hard'?{confirm:hash}:{})},'已重置到 '+short(hash),'')
  }
  async function applyCommit(t,pick){
    const {state:s}=get()
    const label=pick?'拣选提交':'回退提交'
    const parent=t.parents?.length>1?select('mainline','合并提交的主线父提交',t.parents.map((p,i)=>[i+1,`${i+1} · ${short(p)}`])):''
    const answer=await modal(label,summary(t)+`<p>在 ${esc(s.branch||'当前工作区')} ${pick?'应用此次更改并创建新提交。':'创建一个反向提交，保留原提交和后续历史。'}</p>`+
      parent+(pick?'':note('回退提交说明','回退提交：'+t.subject+'\n\n回退 '+t.hash+' 的更改。',true)),label)
    if(answer)return perform(pick?'cherryPick':'revertCommit',{hash:t.hash,...answer,...(answer.mainline?{mainline:Number(answer.mainline)}:{})},label+'已完成','')
  }
  async function revise(t,kind){
    const {state:s}=get()
    if(kind==='rewordCommit'&&t.hash!==s.head){
      const {commits}=await writeChange('previewRebase',{hash:t.hash})
      const answer=await modal('编辑提交说明',summary(t)+'<p>将通过变基改写此提交及随后的 '+(commits.length-1)+' 条本地提交。</p>'+note('新提交说明',commits[0].message,true),'保存并变基',true)
      if(!answer)return
      const plan=commits.map(({hash})=>hash===t.hash?{hash,action:'reword',message:answer.message}:{hash,action:'pick'})
      return perform('interactiveRebase',{hash:t.hash,confirm:t.hash,plan},'已修改提交说明','')
    }
    const actions={
      checkoutCommit:['检出此版本','进入分离 HEAD 状态。要保留之后的新提交，请新建分支。'],
      undoCommit:['撤销最近一次提交','回到第一父提交，改动保留在暂存区。仅适用于本地未推送的最新提交。'],
      rewordCommit:['编辑提交说明','只改写最新未推送提交的说明，暂存区不会随之提交。'],
      dropCommit:['丢弃此提交','从当前分支移除此提交并重放后续提交。这会改写本地历史。'],
      rebaseOntoCommit:['变基到此提交','将当前分支的本地提交重放到此提交之上。'],
      squashCommits:['压缩提交','把从这里到当前 HEAD 的未推送提交合并成一个新提交。使用当前用户作为作者，不运行提交钩子。']
    }
    const [label,hint]=actions[kind]
    let body=summary(t)+`<p>${esc(s.branch||'HEAD')} · ${hint}</p>`
    if(kind==='rewordCommit')body+=note('提交说明',(await api('detail',{hash:t.hash})).message,true)
    if(kind==='squashCommits')body+=note('新提交说明','',true)
    const answer=await modal(label,body,label,kind!=='checkoutCommit')
    if(answer)return perform(kind,{hash:t.hash,confirm:t.hash,...answer},label+'已完成','')
  }

  async function browse(t,path,blame=false){
    if(!path){
      const {paths}=await api('repositoryFiles',{hash:t.hash})
      if(!paths.length)return toast('此提交没有文件')
      const done=modal('浏览此版本的仓库',summary(t)+field('query','筛选文件','','输入文件名或路径').replace('required','')+
        `<select name="path" size="10" required aria-label="版本文件"></select>`,'查看文件')
      const list=$('prompt').querySelector('select'),query=$('prompt').querySelector('input')
      query.oninput=()=>{
        const q=query.value.toLowerCase()
        list.innerHTML=paths.filter(p=>p.toLowerCase().includes(q)).slice(0,1000).map(p=>`<option>${esc(p)}</option>`).join('')
        list.selectedIndex=0
        $('ok').disabled=!list.options.length
      }
      query.oninput()
      list.ondblclick=()=>$('ok').click()
      const choice=await done
      if(!choice)return
      path=choice.path
    }
    const {text,lines}=await api(blame?'lineHistory':'revisionText',{hash:t.hash,path})
    const value=blame?lines.map((r,i)=>`${short(r.id)}  ${r.author}\t${i+1}  ${r.text}`).join('\n'):text
    const form=await modal(blame?'逐行注释（Blame）':'查看历史文件',`<small>${short(t.hash)} · ${esc(path)}</small>
      <pre class="preview source-preview">${esc(value)}</pre>`,'复制内容')
    if(form)return copyValue(value,'文件内容')
  }
  async function interactive(t){
    const {commits}=await writeChange('previewRebase',{hash:t.hash})
    const steps=[['pick','保留'],['drop','丢弃'],['reword','修改说明'],['squash','合并并改说明'],['fixup','合并到前一条']]
    const done=modal('交互式变基',`<small>从旧到新排列。此操作会改写本地历史，遇到冲突将中止。</small>
      <section id="plan">${commits.map((c,i)=>`<div data-step="${i}">
      <div class="row"><code>${short(c.hash)}</code><span class="cut flex" title="${esc(c.subject)}">${esc(c.subject)}</span>
      ${select('step','',steps)}<button type="button" data-move="-1" aria-label="上移">↑</button><button type="button" data-move="1" aria-label="下移">↓</button></div>
      <textarea hidden aria-label="新提交说明">${esc(c.message)}</textarea></div>`).join('')}</section>`,'确认变基',true)
    const list=$('plan')
    list.onclick=e=>{
      const row=e.target.closest('[data-step]'),move=e.target.dataset.move
      if(!move||!row)return
      if(move==='-1'&&row.previousElementSibling)row.previousElementSibling.before(row)
      if(move==='1'&&row.nextElementSibling)row.nextElementSibling.after(row)
    }
    list.onchange=e=>{
      if(e.target.matches('select'))e.target.closest('[data-step]').querySelector('textarea').hidden=!['reword','squash'].includes(e.target.value)
    }
    if(!await done)return
    const plan=[...list.children].map(row=>{
      const action=row.querySelector('select').value
      const message=row.querySelector('textarea').value
      return {hash:commits[row.dataset.step].hash,action,...(['reword','squash'].includes(action)?{message}:{})}
    })
    return perform('interactiveRebase',{hash:t.hash,confirm:t.hash,plan},'交互式变基已完成','')
  }
  async function operation(key,s){
    const op=s.operation, name=opLabel[op]
    const [verb,kind,description]={
      'continue-op':['继续','continueOperation','检查已暂存的冲突解决结果后继续。'],
      'abort-op':['中止','abortOperation','本次操作期间的冲突解决结果可能丢失。'],
      'skip-op':['跳过','skipOperation','放弃当前这一步的更改并继续后续操作。']
    }[key]
    if(name&&await modal(verb+name,`<p>${description}</p>`,verb,key!=='continue-op'))
      return perform(kind,{operation:op},verb+name+'已完成','')
  }
  function banner(s){
    const label=opLabel[s.operation]
    if(!label)return ''
    const command=(key,text,disabled=false)=>btn(key,text,'','plain',disabled?'disabled':'')
    return ` <span class="operation-actions">${command('continue-op','继续'+label,s.conflictCount>0)}
      ${s.operation==='merge'?'':command('skip-op','跳过此步')}${command('abort-op','中止'+label)}</span>`
  }
  async function run(key,t=target){
    const {state:s,commits,scope}=get()
    if(key.startsWith('multi-')&&t?.type==='multi')return multi.run(key,t.rows)
    if(['continue-op','abort-op','skip-op'].includes(key))return operation(key,s)
    if(key==='manage-remotes')return manageRemote()
    if(key==='restore-ref'){
      const removed=lastDeleted
      if(removed?.root===s.root&&await modal('恢复已删除的引用',summary(removed.t)+'<p>恢复刚删除的本地引用，不覆盖同名引用。</p>','恢复')){
        await perform('restoreRef',{stamp:removed.stamp},'已恢复 '+removed.t.name)
        lastDeleted=undefined
        ui.renderTools()
      }
      return
    }
    if(key==='bookmarks'){
      const list=s.bookmarks||[]
      if(!list.length)return toast('右键提交，选择“更多操作”添加书签')
      const answer=await modal('提交书签',select('hash','选择提交',list.map(h=>[h,short(h)+' · '+(commits.find(c=>c.hash===h)?.subject||h)])),'转到提交')
      if(answer)return goTo(answer.hash)
      return
    }
    if(!t)return toast('请先选择分支、标签或提交')
    const {hash,name,ref,upstream}=t
    switch(key){
      case 'new-branch':case 'new-tag':return create(t,key==='new-tag')
      case 'delete-selected':case 'delete-branch':case 'delete-tag':return deleteRef(t)
      case 'rename-branch':{
        const a=await modal('重命名分支',summary(t)+field('target','新分支名称',name),'重命名')
        if(a)return perform('renameBranch',{name,hash,target:a.target.trim()},'已重命名分支',scope===ref?'refs/heads/'+a.target.trim():undefined)
        return
      }
      case 'set-upstream':{
        const remotes=s.branches.filter(b=>b.remote)
        const a=await modal('设置跟踪分支',summary(t)+select('target','上游分支',remotes.map(b=>[b.name,b.name]),upstream||'origin/'+name),'设置上游')
        if(a)return perform('setUpstream',{name,hash,upstream,target:a.target,targetHash:remotes.find(b=>b.name===a.target).hash},'已设置上游分支')
        return
      }
      case 'unset-upstream':
        if(await modal('取消跟踪上游',summary(t)+`<p>解除与 ${esc(upstream)} 的关联，保留两个分支。</p>`,'取消跟踪'))
          return perform('unsetUpstream',{name,hash,upstream},'已取消跟踪')
        return
      case 'tag-info':return modal('标签详情',summary(t)+`<div class="preview">${esc(t.subject)}</div><small>${t.object===t.hash?'轻量标签':'附注标签'} · ${esc(t.object)}</small>`,'关闭')
      case 'push-tag':case 'delete-remote-tag':return remoteTag(t,key==='delete-remote-tag')
      case 'push-branch':return push(t)
      case 'push-until':return push(s.branches.find(b=>b.current),t)
      case 'merge-ref':case 'rebase-ref':case 'pull-merge':case 'pull-rebase':
        return integrate(t,key.includes('rebase'),key.startsWith('pull-'))
      case 'switch-rebase':
        if(!await modal('切换并变基',summary(t)+'<p>先切换到 <b>'+esc(name)+'</b>，再把它的提交重放到 <b>'+esc(s.branch)+'</b> 上。原分支保持不变。如果变基被拒绝，已完成的切换会保留。</p>','切换并变基',true))return
        return perform('switchRebase',{ref,hash,confirm:name},'已切换并变基到 '+s.branch,'')
      case 'switch-update':
        if(!await modal('更新并切换分支',summary(t)+`<p>从 ${esc(upstream)} 快进更新后切换到此分支。若切换被拒绝，已完成的更新会保留。</p>`,'更新并切换'))return
        await writeChange('updateBranch',{name,hash,upstream})
        const current=await api('status')
        return perform('switch',{name,hash:current.branches.find(b=>!b.remote&&b.name===name).hash},'已切换到 '+name,ref)
      case 'checkout-at':{
        const a=await modal('切换到此处的分支',select('ref','分支',s.branches.filter(b=>b.hash===hash&&!b.current).map(b=>[refName(b),b.name])),'下一步')
        if(a)return ui.switchBranch(a.ref)
        return
      }
      case 'reset-commit':return reset(t)
      case 'revert-commit':case 'cherry-pick':return applyCommit(t,key==='cherry-pick')
      case 'checkout-commit':return revise(t,'checkoutCommit')
      case 'undo-commit':return revise(t,'undoCommit')
      case 'reword-commit':return revise(t,'rewordCommit')
      case 'drop-commit':return revise(t,'dropCommit')
      case 'rebase-onto':return revise(t,'rebaseOntoCommit')
      case 'squash-commits':return revise(t,'squashCommits')
      case 'interactive-rebase':return interactive(t)
      case 'fixup-commit':case 'squash-into':{
        const {files,tree}=await writeChange('previewCommit')
        const fix=key==='fixup-commit'
        const answer=await modal(fix?'创建修正提交（Fixup）':'创建压缩提交（Squash）',summary(t)+`<small>用以下已暂存的文件创建跟进提交，等待后续变基整理。</small><div class="preview">${esc(files.join('\n'))}</div>`+(fix?'':note('提交说明','',true)),'创建提交')
        if(answer)return perform(fix?'fixupCommit':'squashInto',{tree,hash,...answer},'已创建跟进提交','')
        return
      }
      case 'copy-hash':return copyValue(hash,'提交 ID')
      case 'copy-subject':return copyValue(t.subject,'提交标题')
      case 'show-message':case 'copy-message':{
        const d=await api('detail',{hash})
        if(key==='copy-message'||await modal('提交说明',`<small>${esc(hash)} · ${esc(d.author)}</small><div class="preview">${esc(d.message)}</div>`,'复制说明'))
          return copyValue(d.message,'提交说明')
        return
      }
      case 'export-patch':{
        const {text}=await api('patchText',{hash})
        if(await modal('创建补丁',summary(t)+`<textarea readonly rows="10" aria-label="Git 补丁">${esc(text)}</textarea>`,'复制补丁'))return copyValue(text,'补丁')
        return
      }
      case 'go-parent':case 'go-child':{
        const ids=key==='go-parent'?t.parents:commits.filter(c=>c.parents?.includes(hash)).map(c=>c.hash)
        const answer=ids.length===1?{hash:ids[0]}:await modal('跳转到关联提交',select('hash','选择提交',options(ids)),'跳转')
        if(answer)return goTo(answer.hash)
        return
      }
      case 'compare-head':return showComparison(hash,s.head)
      case 'compare-ref':{
        const choices=[...s.branches.map(b=>[b.hash,(b.remote?'远程':'本地')+' · '+b.name]),...s.tags.map(t=>[t.hash,'标签 · '+t.name])].filter(([id])=>id!==hash)
        if(!choices.length)return toast('没有指向其他提交的分支或标签')
        const answer=await modal('比较两个版本',summary(t)+select('hash','右侧版本',choices),'比较')
        if(answer)return showComparison(hash,answer.hash)
        return
      }
      case 'compare-local':return showComparison(hash,'')
      case 'mark-compare':
        if(marked?.root===s.root&&marked.hash!==hash){
          const base=marked.hash
          marked=null
          return showComparison(base,hash)
        }
        marked=marked?.hash===hash?null:{root:s.root,hash}
        return toast(marked?'已选定起点，请右键另一条提交进行比较':'已取消比较起点')
      case 'browse-tree':return browse(t)
      case 'file-at-commit':return browse(t,get().fileFilter)
      case 'open-web':{
        const {remotes}=await writeChange('listRemotes')
        const links=[]
        for(const remote of remotes){
          const match=remote.url.match(/^(?:git@|(?:https?|ssh|git):\/\/(?:git@)?)(github\.com|gitlab\.com|gitee\.com|bitbucket\.org)[:/]([\w.-]+(?:\/[\w.-]+)+?)\/?$/)
          if(!match||match[2].split('/').some(p=>p==='.'||p==='..'))continue
          const route=match[1]==='gitlab.com'?'/-/commit/':match[1]==='bitbucket.org'?'/commits/':'/commit/'
          const url='https://'+match[1]+'/'+match[2].replace(/\.git$/,'')+route+hash
          links.push([url,remote.name+' · '+url])
        }
        if(!links.length)return toast('未找到 GitHub、GitLab.com、Gitee 或 Bitbucket 的远端地址',true)
        const answer=await modal('打开远程提交',summary(t)+select('url','提交链接',links)+'<small>需要远端包含此提交。宿主不支持打开链接时会复制地址。</small>','打开')
        if(answer&&!await ui.openCommitLink(answer.url).catch(()=>false))return copyValue(answer.url,'提交链接')
        return
      }
      case 'view-revision':case 'blame-revision':return browse(t,t.path,key==='blame-revision')
      case 'file-log':return ui.fileLog(t.path)
      case 'favorite-ref':return ui.preference('favorites',ref)
      case 'bookmark-commit':return ui.preference('bookmarks',hash)
    }
  }
  let lastDeleted
  return {context,controls,menu,banner,run,canRestore:root=>lastDeleted?.root===root,
    target:()=>target, fileMenu(t){
      target=t
      return showTitle(t)+item('view-revision','查看此版本文件…','source',t.deleted)+item('blame-revision','逐行注释…','list',t.deleted)+
        item('file-log','显示文件历史','history')
    }}

}
