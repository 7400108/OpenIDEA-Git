import { createInterface } from 'node:readline'
import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { buildHtml } from './lib/html.mjs'
import { projectReader } from './lib/projects.mjs'
import { checkHash, git } from './lib/git.mjs'
import { status, history, detail, diff, source, stashDetail, stashDiff } from './lib/read.mjs'
import { action, logKinds } from './lib/actions.mjs'
import { preferences } from './lib/preferences.mjs'
import { comparison, revisionText, patchText, repositoryFiles, lineHistory } from './lib/log-read.mjs'
import { pathActions, pathGroups } from './lib/selection.mjs'

const uri = 'ui://openidea-git/panel-v15.html'
const threadUri = 'ui://openidea-git/thread-v12.html'
// Desktop can restore a tab using the resource URL saved before an upgrade.
const threadUris = new Set([threadUri,...[1,2,3,4,5,6,7,8,9,10,11].map(v=>`ui://openidea-git/thread-v${v}.html`)])
const supportedUris = new Set([uri,...threadUris,...[2,3,4,5,6,7,8,9,10,11,12,13,14].map(v=>`ui://openidea-git/panel-v${v}.html`)])
const mimeType = 'text/html;profile=mcp-app'
const icons = [{src: 'data:image/svg+xml;base64,' + await readFile(new URL('./.codex-plugin/icon.svg', import.meta.url), 'base64'), mimeType: 'image/svg+xml'}]
const info = {name:'openidea-git', title:'Git', version:'1.1.0-preview.15', icons}
const capabilities = {tools:{}, resources:{}}
const readOps = new Map([['history',history], ['detail',detail], ['diff',diff], ['source',source],
  ['stashDetail',stashDetail], ['stashDiff',stashDiff], ['comparison',comparison], ['revisionText',revisionText],
  ['patchText',patchText], ['repositoryFiles',repositoryFiles], ['lineHistory',lineHistory]])
const reads = ['projects','status',...readOps.keys()]
const switches = ['switch','track']
const actions = [...switches,'stage','unstage','hunk','previewCommit','commit','previewPaths',...pathActions,'apply','pop','drop','fetch','updateBranch',...logKinds]
const object = {type:'object', properties:{}, additionalProperties:false}
const schema = (ops, data={type:'object'}) => ({
  type:'object', required:['op'], additionalProperties:false,
  properties:{op:{type:'string',enum:ops}, workspace:{type:'string'}, manual:{type:'boolean'}, followFrom:{type:'string'}, root:{type:'string'}, data}
})
const actionData = {
  type:'object',required:['kind','branch','head'],
  properties:{kind:{type:'string',enum:actions},name:{type:'string'},target:{type:'string'},
    hash:{type:'string'},branch:{type:'string'},head:{type:'string'},
    hashes:{type:'array',minItems:2,maxItems:50,uniqueItems:true,items:{type:'string'}},
    remote:{type:'string'},upstream:{type:'string'},
    paths:{type:'array',items:{type:'string'}},resolve:{type:'boolean'},
    mode:{type:'string',enum:[...pathActions,'soft','mixed','hard','keep','merge','ff-only','no-ff','squash','rebase']},
    folder:{type:'boolean'},stamp:{type:'string'},ref:{type:'string'},
    tagObject:{type:'string'},targetHash:{type:'string'},confirm:{type:'string'},operation:{type:'string'},
    checkout:{type:'boolean'},force:{type:'boolean'},track:{type:'boolean'},fetch:{type:'boolean'},
    mainline:{type:'integer',minimum:1},until:{type:'string'},url:{type:'string'},
    enabled:{type:'boolean'},plan:{type:'array',maxItems:50,items:{type:'object',required:['hash','action'],
      properties:{hash:{type:'string'},action:{type:'string',enum:['pick','drop','reword','squash','fixup']},message:{type:'string'}}}},
    group:{type:'string',enum:pathGroups},filter:{type:'string'},list:{type:'string'},
    path:{type:'string'},staged:{type:'boolean'},patchId:{type:'string'},hunk:{type:'integer'},
    message:{type:'string'},tree:{type:'string'}}
}
const readOnly = {readOnlyHint:true, openWorldHint:false}
const tools = [
  {name:'git_panel', title:'Git', icons, description:'从全局侧栏打开 Git 面板。', inputSchema:object,
    annotations:readOnly,
    _meta:{ui:{resourceUri:uri,visibility:['app']}, 'openai/ui':{entrypoints:[{type:'global'}]}}},
  {name:'git_thread_panel', title:'Git（会话）', icons, description:'在当前会话中打开 Git 面板。', inputSchema:object,
    annotations:readOnly,
    _meta:{ui:{resourceUri:threadUri}, 'openai/ui':{entrypoints:[{type:'thread'}]}}},
  {name:'git_read', title:'读取 Git 面板', description:'读取本地项目的更改、贮藏、分支、标签、提交日志和文件差异，定位当前项目文件。',
    inputSchema:schema(reads), annotations:readOnly, _meta:{ui:{visibility:['app']}}},
  {name:'git_action', title:'管理 Git 更改、提交和引用', description:'管理本地更改和贮藏，将未跟踪文件移到回收站，创建、重命名、切换或删除分支，管理标签和远程，拉取、推送、合并、变基及处理提交历史（重置、回退、拣选、撤销和压缩）。',
    inputSchema:schema(['action'],actionData),
    annotations:{readOnlyHint:false, destructiveHint:true, openWorldHint:true}, _meta:{ui:{visibility:['app']}}}
]
const result = (structuredContent, text='') => ({content:text?[{type:'text',text}]:[], structuredContent})
const errorResult = e => ({isError:true,content:[{type:'text',text:e.message||'Git 操作失败'}]})
const versions=['2025-11-25','2025-06-18','2025-03-26','2024-11-05']

export function createPlugin(send, projects=projectReader()) {
  let roots=[], clientRoots=false, rootRequest, number=0, busy=false
  const listRoots = () => {
    rootRequest='git-roots-'+(++number)
    send({jsonrpc:'2.0',id:rootRequest,method:'roots/list',params:{}})
  }
  async function call({name,arguments:args={},_meta}) {
    if (name==='git_panel' || name==='git_thread_panel') {
      // A model-opened panel may have a workspace when no desktop project is selected.
      const workspaces=_meta?.['x-codex-turn-metadata']?.workspaces
      if(!clientRoots && workspaces && typeof workspaces==='object') {
        roots=Object.keys(workspaces).filter(p=>resolve(p)===p).map(p=>({uri:pathToFileURL(p).href}))
      }
      return result({opened:true},'OpenIDEA Git')
    }
    const {op,workspace,manual=false,root:expected,data={}}=args
    const write=name==='git_action'
    if (write ? op!=='action' || !actions.includes(data?.kind) : name!=='git_read' || !reads.includes(op)) {
      throw new Error('不支持的面板操作')
    }
    if(write && (switches.includes(data.kind)||data.kind==='updateBranch'))checkHash(data.hash)
    const openingThread=op==='projects' && data?.entry==='thread' ? {id:_meta?.threadId} : undefined
    const list=await projects(roots,openingThread)
    if(op==='projects')return result(list)
    const expectedSelection = args.followFrom ?? workspace
    if(!workspace || !list.projects.some(p=>p.path===workspace) || (manual!==true && list.selected!==expectedSelection)) {
      throw new Error('所选项目已变化，请刷新后核对仓库')
    }
    const root=resolve((await git(workspace,['rev-parse','--show-toplevel'])).replace(/\r?\n$/,''))
    if(op==='status') {
      const {head,branch,operation,branches,tags,files,stashes,remotes}=await status(root)
      return result({root,workspace,name:basename(root),head,branch,operation,branches,tags,files,stashes,remotes,...await preferences(root),
        changedCount:files.length,conflictCount:files.filter(f=>f.conflict).length})
    }
    if (root!==expected)throw new Error('工作树已变化，请刷新后重试')
    if(write) {
      if(busy)throw new Error('正在执行 Git 操作，请稍后刷新')
      // Fetch writes only remote-tracking refs. A slow network must not block
      // staging or committing local files, or actions in a different project.
      const localWrite=data.kind!=='fetch'
      if(localWrite)busy=true
      try {
        const now=await projects(roots)
        if(!now.projects.some(p=>p.path===workspace) || (manual!==true && now.selected!==expectedSelection))throw new Error('所选项目已变化，已取消操作')
        return result(await action(root,data))
      } finally { if(localWrite)busy=false }
    }
    const value=await readOps.get(op)(root,data,workspace)
    return result(op==='history'?{commits:value}:value)
  }
  return async request=>{
    const {method,id,params={}}=request
    if(!method && id!=null && id===rootRequest) {
      roots=Array.isArray(request.result?.roots)?request.result.roots:[]
      rootRequest=undefined
      return
    }
    if (method==='notifications/initialized' || method==='notifications/roots/list_changed') {
      if(clientRoots)listRoots()
      return
    }
    if(id==null || !method)return
    const response={jsonrpc:'2.0',id}
    try {
      switch(method) {
        case 'initialize':
          clientRoots=!!params.capabilities?.roots
          response.result={protocolVersion:versions.includes(params.protocolVersion)?params.protocolVersion:versions[0],
            serverInfo:info,capabilities}
          break
        case 'ping': response.result={}; break
        case 'tools/list': response.result={tools}; break
        case 'resources/list': response.result={resources:[{uri,name:'Git',mimeType},{uri:threadUri,name:'Git（会话）',mimeType}]};break
        case 'resources/templates/list':response.result={resourceTemplates:[]};break
        case 'resources/read':
          if(!supportedUris.has(params.uri)) {response.error={code:-32002,message:'未知面板资源'};break}
          response.result={contents:[{uri:params.uri,mimeType,text:await buildHtml(threadUris.has(params.uri)),
            _meta:{ui:{csp:{connectDomains:[],resourceDomains:[]},prefersBorder:false,availableDisplayModes:['inline','fullscreen']},
              'openai/ui':{availableDisplayModes:['fullscreen','inline'],preferredDisplayMode:'fullscreen'}}}]}
          break
        case 'tools/call':
          try {response.result=await call(params)} catch(e) {response.result=errorResult(e)}
          break
        default:response.error={code:-32601,message:'Method not found'}
      }
    } catch {response.error={code:-32603,message:'无法处理面板请求'}}
    send(response)
  }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const send = message=>process.stdout.write(JSON.stringify(message)+'\n')
  const handle=createPlugin(send)
  createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',line=>{
    try {handle(JSON.parse(line))}
    catch {send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})}
  })
}
