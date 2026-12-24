export function createFileActions({api,writeChange,modal,esc,toast,refresh,copyValue,getState,icon,isMac}) {
  const actions = {
    trash:['删除未跟踪的文件','移到回收站','只移动清单中的文件，保留目录、已跟踪文件和被忽略的文件。'],
    rollback:['回滚更改','恢复到 HEAD','所选文件的暂存和未暂存更改都将被丢弃，恢复到当前提交。'],
    rollbackWork:['回滚未暂存的更改','恢复到暂存区版本','仅丢弃工作区的修改，保留暂存区内容。'],
    ignore:['添加到 .gitignore','添加规则','向仓库根目录的 .gitignore 追加以下规则。此文件可提交给团队。'],
    exclude:['添加到 .git/info/exclude','仅本地忽略','以下规则仅对本机仓库生效。'],
    ours:['接受我的版本','接受并暂存','使用当前分支的版本，覆盖当前文件中的冲突处理结果并暂存。'],
    theirs:['接受对方的版本','接受并暂存','使用合入分支的版本，覆盖当前文件中的冲突处理结果并暂存。'],
    patch:['应用补丁','应用到工作区','仅修改下面列出的工作区文件，不会自动暂存。']
  }
  function eligible(target,files) {
    if (target==='rollback'||target==='rollbackWork')return files.filter(f=>!f.conflict&&!f.oldPath&&
      /^[ MD]$/.test(f.x)&&/^[ MD]$/.test(f.y)&&(target==='rollback'||f.hasWork))
    return files
  }
  function menu(files,item) {
    if(!files.length)return ''
    const line='<div role="separator"></div>'
    const action=(target,glyph)=>item('file-op-'+target,actions[target][0]+'…',glyph)
    if(files.some(f=>f.conflict))return files.length===1?line+action('ours','left')+action('theirs','right'):''
    if(files[0].group==='untracked')return line+action('ignore','minus')+action('exclude','minus')+
      line+item('file-op-trash',`删除…<kbd>${isMac?'⌫':'Delete'}</kbd>`,'trash')
    const revert=getState().head&&eligible('rollback',files).length
    const work=revert&&eligible('rollbackWork',files).length&&files.some(f=>f.hasStaged)
    return line+(revert?action('rollback','undo'):'')+(work?action('rollbackWork','undo'):'')+
      item('file-op-copy','复制补丁','copy')+
      (files.some(f=>f.hasStaged)?item('file-op-copy-staged','复制已暂存补丁','copy'):'')
  }
  async function run(key,files=[]) {
    const target=key==='file-op-patch-apply'?'patch':key.slice('file-op-'.length)
    if(target==='copy'||target==='copy-staged'){
      const paths=[...new Set(files.flatMap(f=>f.oldPath?[f.oldPath,f.path]:[f.path]))]
      const {text}=await api('patchText',{paths,staged:target==='copy-staged'})
      return copyValue(text,'补丁')
    }
    if(!Object.hasOwn(actions,target))throw new Error('不支持的文件操作')
    const [title,button,tip]=actions[target]
    const paths=eligible(target,files).map(f=>f.path)
    const trash=target==='trash'
    if(trash&&(!paths.length||files.some(f=>f.group!=='untracked')))throw new Error('请重新选择未跟踪的文件')
    const payload={target,paths}
    if(target==='patch'){
      const form=await modal('粘贴 Git 补丁','<textarea autofocus required name="message" rows="10" maxlength="2097152" aria-label="补丁内容" placeholder="diff --git a/… b/…"></textarea>'+
        '<small>仅支持普通文件的文本补丁。会先检查文件和内容，再由你确认应用。</small>','预览补丁')
      if(!form)return
      payload.message=form.message
    }
    const preview=await writeChange('previewFile',payload)
    const {name,branch,operation}=getState()
    const conflict=target==='ours'||target==='theirs'
    const warning=conflict&&operation==='rebase'
      ?'<b>变基期间，“我的”是已变基的基线，“对方”是正在重放的原分支提交。</b>':''
    const skipped=files.length-paths.length
    const message=preview.removal?'此版本中该文件已删除，将删除本地文件并暂存删除结果。':tip
    const scope=esc(name)+' · '+esc(branch||'分离 HEAD')+' · '+preview.files.length+' 个文件'
    const content=(trash?'<div class="trash-summary"><span>'+icon('trash')+'</span><div><b>'+scope+'</b><small>这些文件未加入版本控制，无法通过 Git 恢复。</small></div></div>':'<p>'+scope+'</p>')+
      '<div class="preview">'+esc((preview.rules||preview.files).join('\n'))+'</div>'+
      (skipped>0?'<small>已跳过 '+skipped+' 个不适用的文件。</small>':'')+warning+
      '<small>'+esc(message)+'</small>'
    const buttonLabel=preview.removal?'删除并暂存':button
    if(!await modal(title,content,buttonLabel,trash||conflict||target.startsWith('rollback')))return
    await writeChange('applyFile',{...payload,stamp:preview.stamp})
    await refresh()
    toast(trash?'已将 '+preview.files.length+' 个文件移到回收站':title+'已完成')
  }
  return {menu,run}
}
