import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {appendFile, lstat, mkdir, readFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {checkPath, git} from './git.mjs'
import {checkWorkFile} from './read.mjs'
import {moveToTrash} from './trash.mjs'

export const fileKinds = ['previewFile','applyFile']

function ensure(ok, message = '所选文件已变化，请刷新后重新确认') {
  if (!ok) throw new Error(message)
}

async function fingerprint(root, path, trash) {
  if (!await checkWorkFile(root,path)) return null
  const file = join(root,path)
  const stat = await lstat(file,{bigint:true})
  if (trash) ensure(stat.isFile() && stat.nlink === 1n, '无法回收链接或特殊文件')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  const result=[Number(stat.mode),hash.digest('hex')]
  if (trash) result.push(String(stat.dev),String(stat.ino),String(stat.ctimeNs))
  return result
}

// Exact, repository-root-relative patterns only. A folder menu contributes its
// visible files, not a broad wildcard that could hide future files.
async function ignoreRules(root, paths, localOnly) {
  const base = localOnly ? resolve(root,(await git(root,['rev-parse','--git-common-dir'])).trimEnd()) : root
  const path = localOnly ? 'info/exclude' : '.gitignore'
  ensure(localOnly || !paths.includes(path), '不能将 .gitignore 自身加入忽略列表，请单独选择其他文件')
  const file = join(base,path)
  let content = ''
  if (await checkWorkFile(base,path)) {
    const stat = await lstat(file)
    ensure(stat.nlink === 1 && stat.size <= 2 * 1024 * 1024, '忽略文件过大或存在硬链接，无法安全写入')
    content = await readFile(file,'utf8')
    ensure(!/[\0\ufffd]/.test(content), '请先将忽略文件保存为 UTF-8 文本')
  }
  const rules = paths.map(name => {
    ensure(!/[\n\r]/.test(name), '包含换行的文件名无法安全加入忽略规则')
    return '/' + name.replace(/[\\*?[\] !#]/g,'\\$&')
  })
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  return {file, content, rules, suffix:(content && !content.endsWith('\n') ? eol : '') + rules.join(eol) + eol}
}

async function patchFiles(root, text) {
  ensure(typeof text === 'string' && text.length <= 2 * 1024 * 1024 && !text.includes('\0') &&
    text.startsWith('diff --git '), '请粘贴不超过 2 MiB 的 Git 文本补丁')
  ensure(!/^(?:GIT binary patch|Binary files |rename |copy |old mode |new mode |(?:new file|deleted file) mode (?!100(?:644|755)\r?$))/m.test(text),
    '不支持二进制、改名、复制、链接或模式更改补丁')
  const output = await git(root,['apply','--numstat','-z','-'],{input:text})
  const paths = output.split('\0').filter(Boolean).map(line => {
    const record = /^\d+\t\d+\t([\s\S]+)$/.exec(line)
    ensure(record, '补丁路径或内容无效')
    return checkPath(record[1])
  })
  ensure(paths.length === (text.match(/^diff --git /gm) || []).length, '补丁文件列表不完整')
  return paths
}

export async function fileAction(root,s,d) {
  const {target} = d
  const conflict = target === 'ours' || target === 'theirs'
  const ignore = target === 'ignore' || target === 'exclude'
  const trash = target === 'trash'
  const patch = target === 'patch'
  const rollback = target === 'rollback' || target === 'rollbackWork'
  ensure(fileKinds.includes(d.kind) && (conflict || ignore || patch || rollback || trash), '未知文件操作')
  ensure(conflict || (!s.operation && !s.files.some(f => f.conflict)), '请先完成当前 Git 操作并解决冲突')
  const text = patch && typeof d.message === 'string' ? d.message : ''
  const input = patch && !text.endsWith('\n') ? text + '\n' : text
  const paths = patch ? await patchFiles(root,input) : d.paths
  ensure(Array.isArray(paths) && paths.length && new Set(paths).size === paths.length, '请选择有效文件')
  const selected = new Set(paths.map(checkPath))
  const rows = new Map()
  for (const file of s.files) {
    if (!selected.has(file.path)) continue
    ensure(!rows.has(file.path), '同一路径同时包含已暂存删除和未跟踪文件，请先核对')
    rows.set(file.path,file)
  }
  const details = []
  for (const path of paths) {
    const file = rows.get(path)
    if (trash) ensure(file?.x === '?' && file.y === '?', '只能将未跟踪的普通文件移到回收站，请刷新确认')
    const disk = await fingerprint(root,path,trash)
    if (trash) ensure(disk)
    if (patch) {
      ensure(!file, '补丁涉及未跟踪、暂存或已修改文件，请先处理。' + path)
    } else {
      ensure(file)
      if (ignore) ensure(file.x === '?' && disk, '仅支持忽略未跟踪的普通文件')
      if (conflict) ensure(paths.length === 1 && file.conflict, '请单独选择一个冲突文件')
      if (rollback) {
        ensure(s.head && !file.oldPath && /^[ MD]$/.test(file.x) && /^[ MD]$/.test(file.y),
          '不能回滚新增、未跟踪、改名、类型变更或冲突文件')
        ensure(target !== 'rollbackWork' || file.y !== ' ', '此文件没有未暂存的更改')
        ensure((file.x === 'D' || file.y === 'D') === !disk, '文件已被重新创建或删除，请先检查本地内容')
      }
    }
    details.push([file,disk])
  }

  // Include the actual staged blob IDs and all conflict stages in the receipt.
  const scope = paths.join('\0').length < 12000 ? ['--',...paths] : []
  const stages = (await git(root,['ls-files','--stage','-z',...scope])).split('\0')
    .filter(line => line && selected.has(line.slice(line.indexOf('\t') + 1)))
  ensure(stages.every(line => /^100(644|755) /.test(line)), '不能修改链接或子模块')
  if (trash) ensure(!stages.length, '所选文件已进入版本控制，请重新确认')
  if (rollback) {
    const tree = (await git(root,['ls-tree','-rz',s.head,...scope])).split('\0')
      .filter(line => line && selected.has(line.slice(line.indexOf('\t') + 1)))
    ensure(tree.length === paths.length && tree.every(line => /^100(644|755) blob /.test(line)), '只能回滚 HEAD 中的普通文件')
  }
  if (patch) {
    const indexed = new Set(stages.map(line => line.slice(line.indexOf('\t') + 1)))
    ensure(paths.every((path,i) => !details[i][1] || indexed.has(path)), '补丁可能覆盖未跟踪或已忽略的本地文件')
    try { await git(root,['apply','--check','--index','--whitespace=nowarn','-'],{input}) }
    catch (error) { throw new Error('补丁不适用于当前文件，尚未应用。\n' + error.message) }
  }
  const rules = ignore && await ignoreRules(root,paths,target === 'exclude')
  const stage = target === 'ours' ? '2' : '3'
  const removal = conflict && !stages.some(line => line.split('\t',1)[0].endsWith(' ' + stage))
  if (conflict) ensure(stages.some(line => /^[0-7]+ [a-f0-9]+ [123]\t/.test(line)))
  const stamp = createHash('sha256').update(JSON.stringify([root,s.head,s.branch,s.operation,target,paths,
    details,stages,rules,input])).digest('hex')
  if (d.kind === 'previewFile') return {stamp,files:paths,rules:rules?.rules,removal}
  ensure(stamp === d.stamp)
  if (trash) {
    await moveToTrash(root,paths.map((path,i)=>({path:join(root,path),hash:details[i][1][1]})))
    return {count:paths.length}
  }
  if (rollback) {
    const source = target === 'rollbackWork' ? [] : ['--source=' + s.head,'--staged']
    await git(root,['restore',...source,'--worktree','--pathspec-from-file=-','--pathspec-file-nul'],
      {input:paths.join('\0')+'\0'})
  } else if (ignore) {
    if (target === 'exclude') await mkdir(dirname(rules.file),{recursive:true})
    await appendFile(rules.file,rules.suffix)
  } else if (conflict) {
    if (removal) await git(root,['rm','-f','--',paths[0]])
    else {
      await git(root,['restore','--'+target,'--worktree','--',paths[0]])
      await git(root,['add','--',paths[0]])
    }
  } else await git(root,['apply','--whitespace=nowarn','-'],{input})
  return {}
}
