import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createLogActions} from '../plugins/openidea-git/public/log-actions.js'

const hash='1234567890'.repeat(4)
const root='D:/项目/示例'
const local={type:'branch',name:'feature/邮件/改版',hash}
const remote={...local,name:'upstream/'+local.name,remote:true}

async function remove(branch,answers,{unmerged=false,changing=false}={}){
  const writes=[],buttons=[]
  const actions=createLogActions({
    get:()=>({state:{root}}),esc:String,short:value=>value.slice(0,8),
    remoteOf:b=>b.name.startsWith('upstream/')?'upstream':undefined,changing:()=>changing,
    async modal(title,html,button,danger){
      buttons.push(button)
      assert.equal(danger,true)
      assert.ok(html.includes(root)&&html.includes(branch.name)&&html.includes(hash.slice(0,8)))
      assert.doesNotMatch(html,/<input|<textarea|输入完整名称/)
      return answers.shift()?{}:null
    },
    async writeChange(kind,data){
      writes.push({kind,...data})
      if(unmerged&&!data.force)throw new Error('该分支尚未合并')
      return {}
    },
    refresh(){},toast(){}
  })
  await actions.run('delete-branch',branch)
  return {writes,buttons}
}

test('删除远程分支只需一次确认，保留完整目标及版本校验',async()=>{
  assert.deepEqual(await remove(remote,[true]),{
    buttons:['删除远程分支'],
    writes:[{kind:'deleteRemoteBranch',remote:'upstream',hash,name:remote.name,confirm:remote.name}]
  })
  assert.deepEqual((await remove(remote,[false])).writes,[])
  assert.deepEqual(await remove({...remote,name:'gone/main'},[true]),{buttons:[],writes:[]})
  await assert.rejects(remove(remote,[true],{changing:true}),/项目正在切换/)
})

test('删除本地分支无需输入，尚未合并时额外确认强制删除',async()=>{
  const normal={kind:'deleteBranch',hash,name:local.name}
  assert.deepEqual(await remove(local,[true]),{buttons:['删除分支'],writes:[normal]})
  assert.deepEqual(await remove(local,[true,true],{unmerged:true}),{
    buttons:['删除分支','强制删除'],
    writes:[normal,{...normal,force:true,confirm:local.name}]
  })
  assert.deepEqual((await remove(local,[true,false],{unmerged:true})).writes,[normal])
  assert.deepEqual((await remove({...local,current:true},[])).writes,[])
})
