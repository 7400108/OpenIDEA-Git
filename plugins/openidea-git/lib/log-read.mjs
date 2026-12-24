import { checkHash, checkPath, git, reachableCommit } from './git.mjs'
import { checkWorkFile, filesBetween } from './read.mjs'

export async function comparison(root,{base,hash=''}) {
  const files=await filesBetween(root,base,hash)
  if(!hash)return {base,hash,files}
  const counts=await git(root,['rev-list','--left-right','--count',base+'...'+hash,'--'])
  const [left,right]=counts.trim().split(/\s+/).map(Number)
  return {base,hash,files,left,right}
}

export async function repositoryFiles(root,{hash}) {
  await reachableCommit(root,hash)
  const data=await git(root,['ls-tree','-r','--name-only','-z',hash,'--'])
  return {paths:data.split('\0').filter(Boolean)}
}

// Always read the exact committed blob. Never fall back to a file on disk.
export async function revisionText(root,{hash,path}) {
  checkPath(path)
  await reachableCommit(root,hash)
  const entry=await git(root,['ls-tree','-z',hash,'--',path])
  const [meta,file]=entry.replace(/\0$/,'').split(/\t(.*)/s)
  const [,type,object]=meta.split(' ')
  if(file!==path||type!=='blob')throw new Error('所选版本中没有此文件')
  const bytes=Number(await git(root,['cat-file','-s',checkHash(object)]))
  if(bytes>1024*1024)throw new Error('文件大于 1 MiB，无法预览全文')
  const text=await git(root,['cat-file','blob',object])
  if(text.includes('\0'))throw new Error('二进制文件不支持文本预览')
  return {text}
}

export async function lineHistory(root,{hash,path}) {
  const {text}=await revisionText(root,{hash,path})
  if(text.replace(/\n$/,'').split('\n',5001).length>5000)throw new Error('超过 5000 行，无法显示完整的逐行注释')
  const raw=await git(root,['blame','--no-textconv','--line-porcelain',hash,'--',path])
  let id,author
  const lines=[]
  for(const row of raw.split('\n')){
    if(/^[a-f\d]{40,64} \d+ \d+/.test(row))id=row.split(' ')[0]
    else if(row.startsWith('author ')) author=row.slice(7)
    else if(row.startsWith('\t')) lines.push({id,author,text:row.slice(1)})
  }
  return {lines}
}

export async function patchText(root,{hash='',paths,staged=false}) {
  const options=['--no-ext-diff','--no-textconv','--binary','--full-index','--src-prefix=a/','--dst-prefix=b/']
  let args
  if(hash!==''){
    await reachableCommit(root,hash)
    args=['show','--no-show-signature','--no-notes','--format=','--first-parent','--diff-merges=first-parent','--root',...options,hash,'--']
  }else{
    if(typeof staged!=='boolean')throw new Error('暂存区参数无效')
    if(!Array.isArray(paths)||!paths.length||paths.length>500)throw new Error('请选择要导出补丁的文件（最多 500 个）')
    for(const path of paths)await checkWorkFile(root,checkPath(path))
    let base='--cached'
    if(!staged){
      const head=await git(root,['rev-parse','--verify','--quiet','HEAD'],{allow:[0,1]})
      // An unborn branch has no HEAD. Diff against Git's empty tree, without writing an object.
      base=checkHash((head||await git(root,['hash-object','-t','tree','--stdin'],{input:''})).trim())
    }
    args=['diff',...options,base,'--',...paths]
  }
  const text=await git(root,args,{maxBuffer:4*1024*1024})
  if (!text)throw new Error('没有可导出的已跟踪差异')
  if (text.includes('\uFFFD'))throw new Error('补丁包含非 UTF-8 文本，不能安全复制')
  return {text}
}
