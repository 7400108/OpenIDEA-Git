import test from 'node:test'
import assert from 'node:assert/strict'
import { refTree, fileTree, changeRows } from '../plugins/openidea-git/public/trees.js'

const branches=[
  { name:'main' }, { name:'origin/main', remote:true },
  { name:'codex/登录', current:true }, { name:'origin/codex/登录', remote:true }
]
const tags=[{ name:'v1' },{ name:'release/2' }]

test('分支、远程和标签按完整引用筛选，当前分支置顶并与选中分支分开显示', () => {
  const html=refTree(branches,tags,'refs/remotes/origin/main')
  const refs=[...html.matchAll(/data-ref="([^"]*)"/g)].map(m=>m[1])
  assert.deepEqual(refs,[
    '', 'all', 'refs/heads/codex/登录', 'refs/heads/main',
    'refs/remotes/origin/main','refs/remotes/origin/codex/登录','refs/tags/release/2','refs/tags/v1'
  ])
  assert.match(html,/登录<\/span><span class="gt-note">当前<\/span>/)
  assert.match(html,/data-ref="refs\/remotes\/origin\/main" aria-pressed="true"/)
  assert.equal(html.match(/aria-pressed="true"/g).length,1)
  assert.equal(html.match(/<details open /g).length,7)
  assert.match(html,/data-path="远程\/origin\/codex"/)
  assert.match(html,/data-path="本地\/codex"/)
  const filtered=refTree(branches,tags,'',' CODEX/登录 ')
  assert.equal(filtered.match(/data-ref=/g).length,2)
  assert.doesNotMatch(filtered,/main|标签/)
  assert.match(refTree(branches,tags,'all','unknown'),/没有匹配/)
  assert.match(refTree([],[],'all'),/data-ref="all" aria-pressed="true"/)
  assert.match(refTree([],[],''),/data-ref="" aria-pressed="true"/)
})

test('本地分支显示同步差距，更新按钮独立于日志筛选，失效上游只显示提示', () => {
  const tracked={upstream:'origin/main',upstreamRemote:'origin',behind:12,ahead:2}
  const html=refTree([
    {...tracked,name:'功能/购物车',current:true},
    {...tracked,name:'仅领先',behind:0},
    {...tracked,name:'缺失',upstreamMissing:true},
    {...tracked,name:'本地',upstream:''},
    {...tracked,name:'本地跟踪',upstream:'main',upstreamRemote:''},
    {...tracked,name:'origin/main',remote:true}
  ],[],'refs/heads/功能/购物车')
  assert.equal(html.match(/data-do="update-branch"/g).length,1)
  assert.match(html,/data-do="log-ref" data-ref="refs\/heads\/功能\/购物车" aria-pressed="true"[^>]*aria-current="true"/)
  assert.match(html,/<\/button><div class="gt-sync"><button class="gt-pull" data-do="update-branch" data-ref="refs\/heads\/功能\/购物车"[^>]*>↙12<\/button>/)
  assert.equal(html.match(/>↗2<\/span>/g).length,2)
  assert.match(html,/未推送到 origin\/main/)
  assert.match(html,/12 个提交（未更新）/)
  assert.match(html,/class="gt-missing" title="找不到上游分支 origin\/main">上游失效/)
  assert.doesNotMatch(refTree([{...tracked,name:'已同步',ahead:0,behind:0}]),/gt-sync/)
  const escaped=refTree([{...tracked,name:'a"<b',upstream:'origin/"<script>'}])
  assert.doesNotMatch(escaped,/<script>|a"<b/)
  assert.match(escaped,/更新分支 a&quot;&lt;b · 落后 origin\/&quot;&lt;script&gt; 12 个提交/)
})

test('合并单路径目录、统计嵌套文件数、排序后依然使用原始文件索引', () => {
  const files=[
    {path:'README',status:'M'}, {path:'app/src/dao/B.java',oldPath:'b.old',status:'R'},
    {path:'app/src/dao/A.java',status:'A'}, {path:'app/src/controller/Query.java',status:'M'},
    {path:'app',status:'D'}
  ]
  assert.doesNotMatch(fileTree(files,'示例项目'),/aria-pressed="true"|gt-leaf active/)
  const html=fileTree(files,'示例项目',1)
  assert.deepEqual([...html.matchAll(/data-i="(\d+)"/g)].map(m=>Number(m[1])),[3,2,1,4,0])
  assert.match(html,/示例项目<\/span><span class="gt-note">5<span> 个文件/)
  assert.match(html,/app\/src<\/span><span class="gt-note">3<span> 个文件/)
  assert.match(html,/dao<\/span><span class="gt-note">2<span> 个文件/)
  assert.match(html,/data-i="1" data-status="R" aria-pressed="true"[^>]+title="b.old → app\/src\/dao\/B.java"/)
  assert.equal(html.match(/<details open /g).length,4)
  assert.match(html,/data-path="示例项目\/app\/src\/dao"/)
  assert.match(fileTree([], '空仓库'),/0<span> 个文件/)
})

test('更改与未跟踪分组互斥，部分暂存仅显示一行并保留两侧状态及改名前路径',()=>{
  const rows=changeRows([
    {path:'src/a',x:'R',y:'M',oldPath:'a'},
    {path:'src/new',x:'?',y:'?'},
    {path:'src/b',x:'A',y:' '},
    {path:'src/c',x:' ',y:'D'},
    {path:'src/conflict',x:'U',y:'U',conflict:true}
  ])
  assert.deepEqual(rows.map(f=>[f.index,f.group,f.mark,f.hasStaged,f.hasWork,f.staged]),[
    [0,'tracked','M',true,true,false],
    [1,'tracked','A',true,false,true],
    [2,'tracked','D',false,true,false],
    [3,'tracked','U',false,true,false],
    [4,'untracked','?',false,true,false]
  ])
  assert.equal(rows[0].oldPath,'a')
  const html=fileTree(rows.filter(f=>f.group==='tracked'),'项目',0,{local:true})
  assert.equal(html.match(/data-do="file"/g).length,4)
  assert.doesNotMatch(html,/checkbox|gt-one|data-do="one"/)
  assert.match(html,/title="a → src\/a\n部分暂存 · 修改 · 右键查看操作"/)
  assert.match(html,/class="gt-stage" data-work>部分暂存<\/span>/)
  assert.match(html,/class="gt-stage">已暂存<\/span>/)
  assert.match(html,/class="gt-stage" data-work>冲突<\/span>/)
  assert.match(html,/项目<\/span><span class="gt-note">4<span> 个文件/)
})

test('加入版本控制的新增文件保持未暂存，按工作区版本查看',()=>{
  const files=changeRows([{path:'src/新建.tsx',x:' ',y:'A'}])
  const [row]=files
  assert.equal(row.group,'tracked')
  assert.equal(row.mark,'A')
  assert.equal(row.hasStaged,false)
  assert.equal(row.hasWork,true)
  assert.equal(row.staged,false)
  const html=fileTree(files,'示例',-1,{local:true})
  assert.match(html,/title="src\/新建.tsx\n未暂存 · 新增 · 右键查看操作"/)
  assert.doesNotMatch(html,/checkbox|gt-one|data-do="one"|gt-stage/)
})

test('未跟踪文件通过右键加入版本控制，仓库名仅作展示，目录按相对路径操作',()=>{
  const names=['page.tsx','style.css','types.ts','package-lock.json','package.json','items.json']
  const files=changeRows(names.map(name=>({path:'src/app/'+name,x:'?',y:'?'})))
  const html=fileTree(files,'仓库 <01>',-1,{local:true})
  assert.match(html,/仓库 &lt;01&gt;<\/span><span class="gt-note">6<span> 个文件/)
  assert.deepEqual([...html.matchAll(/data-path="([^"]*)"/g)].map(m=>m[1]),['','src','src/app'])
  assert.equal(html.match(/aria-haspopup="menu"/g).length,9)
  assert.doesNotMatch(html,/checkbox|data-do="one"|class="mark|>\?</)
  assert.equal(html.match(/data-status="\?"/g).length,6)
  for(const kind of ['jsx','css','ts','lock','package','json'])assert.ok(html.includes('class="gt-'+kind+'"'))
})

test('本地更改使用原始行序号和状态，所有文件仅用右键操作，支持不重复仓库根节点', () => {
  const files=[
    {index:54,path:'src/ui/tip.js',mark:'M'},
    {index:30,path:'src/ui/page.wxss',mark:'A',staged:true},
    {index:7,path:'src/ui/page.json',mark:'U',conflict:true}
  ]
  const html=fileTree(files,'示例',30,{local:true,branch:'修复/首页'})
  assert.match(html,/修复\/首页/)
  assert.match(html,/class="gt-leaf active" data-do="file" data-i="30" data-status="A"/)
  assert.equal(html.match(/<button /g).length,3)
  assert.equal(html.match(/aria-haspopup="menu"/g).length,6)
  assert.match(html,/data-i="54" data-status="M"/)
  assert.match(html,/data-i="7" data-status="U"/)
  assert.doesNotMatch(html,/checkbox|gt-one|data-do="one"|data-do="detail-file"/)
  const noRoot=fileTree(files,'',7,{local:true})
  assert.equal(noRoot.match(/<details open /g).length,2)
  assert.match(noRoot,/data-path="src"/)
  assert.match(noRoot,/data-path="src\/ui"/)
})

test('不把特殊分支名、目录名、路径或重命名前的文件名当成 HTML', () => {
  const name='__proto__/constructor/"><img src=x onerror="alert(1)">'
  const text=refTree([{ name }],[{ name }],'refs/heads/'+name)+
    fileTree([{ path:name,oldPath:"'&<script>",status:'R' }],'<svg onload="x">')
  assert.doesNotMatch(text,/<img|<script|<svg onload/)
  assert.match(text,/&quot;&gt;&lt;img/)
  assert.match(text,/&#39;&amp;&lt;script&gt; → __proto__/)
  assert.match(text,/data-ref="refs\/heads\/__proto__\/constructor\/&quot;&gt;/)
})
