let ready, sequence = 0, route, canOpenFiles = false, canOpenLinks = false

// A desktop deep link can either create this panel or navigate an existing one.
export function onNavigate(callback) {
  route=callback
  window.addEventListener('message', ({source,data})=>{
    if(source===window.parent && data?.jsonrpc==='2.0' && data.method==='openai/notifications/navigate') {
      route(data.params?.url)
    }
  })
}

// MCP Apps run inside a sandboxed iframe. Only its direct parent is a peer.
function send(message) {
  window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*')
}

function request(method, params, timeout) {
  const id = ++sequence
  return new Promise((resolve, reject) => {
    function cleanup() {
      clearTimeout(timer)
      window.removeEventListener('message', receive)
    }
    function receive({ source, data }) {
      if (source !== window.parent || data?.jsonrpc !== '2.0' || data.id !== id || 'method' in data) return
      if (!data.error && !Object.hasOwn(data, 'result')) return
      cleanup()
      if (data.error) reject(new Error(data.error.message || 'Codex 拒绝了请求'))
      else resolve(data.result)
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(method === 'ui/initialize' ? '连接 Codex 面板超时，请重新打开。' :
        method === 'openai/files/open' ? '等待 Codex 打开文件超时。' :
        'Git 操作响应超时，操作可能仍在进行。请先刷新仓库确认结果。'))
    }, timeout)
    window.addEventListener('message', receive)
    try { send({ id, method, params }) }
    catch (error) { cleanup(); reject(error) }
  })
}

async function initialize() {
  if (window.parent === window) throw new Error('请从 Codex 侧边栏或会话面板打开 OpenIDEA Git。')
  const host = await request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'OpenIDEA Git', version: '1.1.0-preview.13' },
    appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] }
  }, 15000)
  if (!host || typeof host !== 'object') throw new Error('Codex 面板初始化响应无效')
  canOpenFiles = !!host.hostCapabilities?.experimental?.['openai/files']
  canOpenLinks = !!host.hostCapabilities?.openLinks
  route?.(host.hostContext?.['openai/deepLink']?.url)
  send({ method: 'ui/notifications/initialized', params: {} })
}

function connect() {
  // Concurrent initial reads must wait for the same handshake. Never replay tool calls.
  return ready ??= initialize().catch(error => { ready = undefined; throw error })
}

export async function openCommitLink(url) {
  await connect()
  if(!canOpenLinks || !/^https:\/\/(github\.com|gitlab\.com|gitee\.com|bitbucket\.org)\//.test(url))return false
  const reply=await request('ui/open-link',{url},15000)
  return !reply?.isError
}

export async function openProjectFile(path) {
  await connect()
  if (!canOpenFiles) return false
  await request('openai/files/open', {path}, 15000)
  return true
}

export async function invoke(name, args = {}) {
  await connect()
  const result = await request('tools/call', { name, arguments: args }, 120000)
  if (result?.isError) {
    const text = result.content?.find(item => item.type === 'text')?.text
    throw new Error(text || result._meta?.error?.message || 'Git 操作失败')
  }
  const payload = result?.structuredContent ?? result?._meta?.structuredContent
  if (!payload || typeof payload !== 'object') throw new Error('Git 工具未返回有效的结构化数据')
  return payload
}
