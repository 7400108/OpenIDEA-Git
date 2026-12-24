import { execFile } from 'node:child_process'
import { isAbsolute, win32 } from 'node:path'

export const containingRef = (root, hash, refs) => git(root, [
  'for-each-ref', '--count=1', '--format=%(refname)', '--contains=' + hash, ...refs
])

// Restrict mutation targets to commits exposed by the log, including a
// detached HEAD. Stashes, dangling objects and annotated tag ids are not commits.
export async function reachableCommit(root, hash) {
  const target = checkHash(hash)
  const line = await git(root, ['show', '--no-patch', '--no-show-signature', '--no-notes',
    '--format=%H%x00%P%x00%s', target + '^{commit}', '--'])
  const [id, parents, subject] = line.trimEnd().split('\0')
  if (id !== target) throw new Error('请选择完整的提交 ID')
  if (!await containingRef(root, target, ['refs/heads', 'refs/remotes', 'refs/tags'])) {
    try {
      await git(root, ['merge-base', '--is-ancestor', target, 'HEAD'])
    } catch {
      throw new Error('所选提交已不在可见的分支、标签或 HEAD 历史中，请重新选择')
    }
  }
  return {hash: target, parents: parents ? parents.split(' ') : [], subject}
}

export function checkPath(path) {
  if (typeof path !== 'string' || !path || isAbsolute(path) || win32.isAbsolute(path) ||
      /^[a-z]:/i.test(path) || path.includes('\0') ||
      path.split(/[\\/]/).some(x => !x || x === '.' || x === '..' || /^\.git[. ]*$/i.test(x))) {
    throw new Error('文件路径无效')
  }
  return path
}

export function checkHash(hash) {
  if (typeof hash !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) {
    throw new Error('提交 ID 无效')
  }
  return hash
}

const env = {
  ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never',
  GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no', LC_ALL: 'C'
}
for (const name of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_PREFIX']) delete env[name]

export function git(root, args, {allow = [0], input, maxBuffer = 16 * 1024 * 1024, indexFile, editor, sequenceEditor} = {}) {
  return new Promise((resolve, reject) => {
    const childEnv = {...env}
    if (indexFile) childEnv.GIT_INDEX_FILE = indexFile
    if (editor) childEnv.GIT_EDITOR = editor
    if (sequenceEditor) childEnv.GIT_SEQUENCE_EDITOR = sequenceEditor
    const child = execFile('git', [
      // Git 2.35 stash -u uses internal pathspec magic to clean up untracked files.
      '--no-optional-locks', ...(args[0] === 'stash' ? [] : ['--literal-pathspecs']),
      '-c', 'color.ui=false', '-c', 'core.quotepath=false',
      ...args
    ], {cwd: root, env:childEnv, windowsHide: true, timeout: 90000, encoding: 'utf8', maxBuffer},
    (error, stdout, stderr) => {
      if (!error || allow.includes(error.code)) return resolve(stdout)
      const message = error.killed ? 'Git 操作超时，请检查仓库状态和网络' :
        stderr.trim() || stdout.trim() || error.message
      const safe = message.replace(/(https?:\/\/)[^\s/]+@/gi, '$1***@').slice(0, 2400)
      reject(Object.assign(new Error(safe), {code:error.code}))
    })
    child.stdin.on('error', () => {}) // Git can exit before reading stdin.
    child.stdin.end(input)
  })
}
