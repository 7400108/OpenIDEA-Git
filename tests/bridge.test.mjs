import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { buildHtml } from '../plugins/openidea-git/lib/html.mjs'

test('panel packages its styles, scripts and icon in one offline HTML resource', async () => {
  const html = await buildHtml()
  const scripts = [...html.matchAll(/<script type="module">([\s\S]+?)<\/script>/g)]
  assert.equal(scripts.length, 1)
  const script = scripts[0][1]
  new Script('"use strict";\n' + script)
  assert.equal(html.includes('data:image/svg+xml;base64,'), true)
  assert.equal(html.includes('.df-code'), true)
  assert.equal(script.includes('ui/initialize'), true)
  assert.equal(/\b(?:href|src)="\//.test(html), false)
  assert.equal(/\b(?:fetch|import)\s*\(|^import |^export /m.test(script), false)
})

async function fixture(t) {
  const listeners = new Set(), sent = []
  const parent = { postMessage: packet => sent.push(packet) }
  globalThis.window = {
    parent,
    addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn)
  }
  t.after(() => { delete globalThis.window })
  const respond = (request, response, source = parent) => {
    const data = { jsonrpc: '2.0', id: request.id, ...response }
    for (const listener of listeners) listener({ data, source })
  }
  const bridge = await import('../plugins/openidea-git/public/bridge.js?' + encodeURIComponent(t.name))
  return { ...bridge, sent, respond, listeners }
}

const tick = () => new Promise(resolve => setImmediate(resolve))

test('提交链接只在宿主支持时打开，拒绝其他站点与非 HTTPS 地址',async t=>{
  const {openCommitLink,sent,respond}=await fixture(t)
  const url='https://github.com/example/test/commit/'+'a'.repeat(40)
  const opening=openCommitLink(url)
  respond(sent[0],{result:{hostCapabilities:{openLinks:{}}}})
  await tick()
  assert.equal(sent[2].method,'ui/open-link')
  assert.deepEqual(sent[2].params,{url})
  respond(sent[2],{result:{}})
  assert.equal(await opening,true)
  assert.equal(await openCommitLink('https://github.com.example.invalid/path'),false)
  assert.equal(await openCommitLink('file:///C:/example'),false)
  assert.equal(sent.length,3)
})

test('宿主支持打开文件时只传实际绝对路径，错误不重复发送', async t=>{
  const {openProjectFile,sent,respond,listeners}=await fixture(t)
  const path='C:\\本地 仓库\\src\\文件 #1.js'
  const opening=openProjectFile(path)
  respond(sent[0],{result:{hostCapabilities:{experimental:{'openai/files':{}}}}})
  await tick()
  assert.equal(sent[2].method,'openai/files/open')
  assert.deepEqual(sent[2].params,{path})
  respond(sent[2],{result:{}})
  assert.equal(await opening,true)
  const failed=openProjectFile(path)
  await tick()
  respond(sent[3],{error:{code:-1,message:'文件不可用'}})
  await assert.rejects(failed,/文件不可用/)
  assert.equal(sent.length,4)
  assert.equal(listeners.size,0)
})

test('旧版宿主不支持文件跳转时不发送文件路径', async t=>{
  const {openProjectFile,sent,respond}=await fixture(t)
  const opening=openProjectFile('/work/project/plain.txt')
  respond(sent[0],{result:{hostCapabilities:{}}})
  assert.equal(await opening,false)
  assert.deepEqual(sent.map(x=>x.method),['ui/initialize','ui/notifications/initialized'])
})

test('全局 Git 入口处理首次项目链接和已打开面板中的后续导航', async t=>{
  const { invoke,onNavigate, sent, respond }=await fixture(t)
  const paths=[]
  onNavigate(path=>paths.push(path))
  const first=invoke('git_read',{op:'projects'})
  respond(sent[0],{result:{hostContext:{'openai/deepLink':{url:'/project/first'}}}})
  await tick()
  respond(sent[2],{result:{structuredContent:{projects:[]}}})
  await first
  const event={method:'openai/notifications/navigate',params:{url:'/project/next'}}
  respond({},event,{})
  respond({},event)
  assert.deepEqual(paths,['/project/first','/project/next'])
})

test('the iframe handshakes once, checks the sender and correlates concurrent tool replies', async t => {
  const { invoke, sent, respond, listeners } = await fixture(t)
  const a = invoke('status')
  const b = invoke('history', { skip: 100 })
  assert.deepEqual(sent.map(x => x.method), ['ui/initialize'])
  assert.equal(sent[0].params.protocolVersion, '2026-01-26')
  assert.deepEqual(sent[0].params.appCapabilities.availableDisplayModes, ['inline', 'fullscreen'])
  respond(sent[0], { result: {} }, {}) // a sibling frame
  respond(sent[0], { method: 'tools/call', params: { name: 'unexpected' } })
  await tick()
  assert.equal(sent.length, 1)
  respond(sent[0], { result: { protocolVersion: '2026-01-26' } })
  await tick()
  assert.deepEqual(sent.map(x => x.method), ['ui/initialize', 'ui/notifications/initialized', 'tools/call', 'tools/call'])
  assert.equal(sent[1].id, undefined)
  assert.deepEqual(sent[3].params, { name: 'history', arguments: { skip: 100 } })
  const result = { branch: 'main' }
  respond(sent[2], { result: { structuredContent: { branch: 'fake' } } }, {})
  respond(sent[3], { result: { _meta: { structuredContent: { commits: [] } } } })
  respond(sent[2], { result: { structuredContent: result, _meta: { debug: true } } })
  assert.equal(await a, result)
  assert.deepEqual(await b, { commits: [] })
  assert.equal(listeners.size, 0)
})

test('RPC errors and tool errors reach the caller without repeating an operation', async t => {
  const { invoke, sent, respond, listeners } = await fixture(t)
  const first = invoke('test')
  respond(sent[0], { result: { protocolVersion: '2026-01-26' } })
  await tick()
  respond(sent[2], { error: { code: -32602, message: '参数错误' } })
  await assert.rejects(first, /参数错误/)
  const next = invoke('test')
  await tick()
  respond(sent[3], { result: { isError: true, content: [{ type: 'text', text: '操作中止' }] } })
  await assert.rejects(next, /操作中止/)
  assert.equal(sent.length, 4)
  assert.equal(listeners.size, 0)
})

test('a timeout clears pending listeners and allows another handshake', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { invoke, sent, respond, listeners } = await fixture(t)
  const first = invoke('test')
  t.mock.timers.tick(15000)
  await assert.rejects(first, /超时/)
  assert.equal(listeners.size, 0)
  const next = invoke('test')
  respond(sent[1], { result: { protocolVersion: '2026-01-26' } })
  await tick()
  t.mock.timers.tick(120000)
  await assert.rejects(next, /刷新仓库/)
  assert.equal(listeners.size, 0)
})
