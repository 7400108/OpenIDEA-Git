// Keep the selection in log order even after Ctrl-clicking out of sequence.
export function createMultiLog({api,writeChange,modal,esc,short,copyValue,showComparison,perform,item}){
  function menu(rows){
    const entry=(key,label,glyph,off=false)=>item('multi-'+key,label,glyph,off)
    const merge=rows.some(c=>c.parents.length>1)
    return '<div class="menu-label">已选 '+rows.length+' 条提交</div>'+
      entry('hash','复制提交 ID','copy')+entry('message','查看提交说明…','files')+entry('patch','创建补丁…','files')+
      (rows.length===2?entry('compare','比较这两个版本','compare'):'')+
      '<div role="separator"></div>'+
      entry('pick','批量拣选…','pick',merge)+entry('revert','批量回退…','undo',merge)+
      entry('squash','压缩所选提交…','commit')+item('multi-drop','丢弃所选提交…','trash',false,'',true)
  }
  async function run(key,rows){
    if(key==='multi-hash')return copyValue(rows.map(r=>r.hash).join('\n'),'提交 ID')
    if(key==='multi-compare')return showComparison(rows[1].hash,rows[0].hash)
    const oldest=rows.at(-1).hash
    const items=rs=>'<div class="preview">'+rs.map(c=>short(c.hash)+'  '+esc(c.subject)).join('\n')+'</div>'
    if(key==='multi-message'||key==='multi-patch'){
      const patch=key==='multi-patch',label=patch?'补丁':'提交说明'
      const parts=[]
      let total=0
      for(const c of patch?rows.slice().reverse():rows){
        const value=patch?(await api('patchText',{hash:c.hash})).text:(await api('detail',{hash:c.hash})).message
        total+=value.length
        if(total>1048576)throw new Error('所选内容超过 1 MiB，请减少选择的提交数')
        parts.push(value)
      }
      const text=parts.join(patch?'\n':'\n\n')
      if(await modal(label+' · '+rows.length+' 条提交','<textarea readonly rows="12">'+esc(text)+'</textarea>','复制'+label))return copyValue(text,label)
      return
    }
    if(key==='multi-pick'||key==='multi-revert'){
      const pick=key==='multi-pick',ordered=pick?rows.slice().reverse():rows
      const hashes=ordered.map(c=>c.hash)
      const label=pick?'批量拣选':'批量回退'
      const explanation=pick?'从下往上应用所选提交。':'从上往下依次创建反向提交，保留原始历史。'
      if(await modal(label+' · '+rows.length+' 条提交','<p>'+explanation+'请核对下方执行顺序，遇到冲突将暂停。</p>'+items(ordered),label))
        return perform(pick?'cherryPickMany':'revertMany',{hashes,confirm:hashes.join(',')},label+'已完成','')
      return
    }
    const squash=key==='multi-squash',label=squash?'压缩所选提交':'丢弃所选提交'
    const selected=new Set(rows.map(c=>c.hash))
    const {commits}=await writeChange('previewRebase',{hash:oldest})
    if(commits.filter(c=>selected.has(c.hash)).length!==rows.length)throw new Error('请选择当前分支同一段线性历史中的提交')
    if(squash&&commits.slice(0,rows.length).some(c=>!selected.has(c.hash)))throw new Error('只能压缩连续的提交，请取消筛选后重新选择')
    if(!squash&&commits.length===rows.length){
      // Include a preceding commit only if one is available for a safe replay.
      throw new Error('不能丢弃整个变基范围。若要删除直到 HEAD 的所有提交，请在其父提交上选择“重置当前分支到此处”。')
    }
    const message=squash?'<label>新提交说明<textarea name="message" rows="5" maxlength="20000" required>'+esc(commits.slice(0,rows.length).map(c=>c.message).join('\n\n'))+'</textarea></label>':''
    const answer=await modal(label,'<p>这将改写本地历史，重新生成后续提交。</p>'+items(rows)+message,label,true)
    if(!answer)return
    const plan=commits.map(c=>{
      if(!selected.has(c.hash))return {hash:c.hash,action:'pick'}
      if(squash&&c.hash===oldest)return {hash:c.hash,action:'reword',message:answer.message}
      return {hash:c.hash,action:squash?'fixup':'drop'}
    })
    return perform('interactiveRebase',{hash:oldest,confirm:oldest,plan},label+'已完成','')
  }
  return {menu,run}
}
