const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escape = value => value.replace(/[&<>"']/g, c => entities[c])
const note = text => `<div class="df-note">${escape(text)}</div>`
const number = n => `<span class="df-num" aria-hidden="true">${n ?? ''}</span>`
const blank = '<div class="df-blank" aria-hidden="true"></div>'
const pair = (left, right, anchor = '') => `<div class="df-pair"${anchor}>${left ?? blank}${right ?? blank}</div>`
const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

// Both sides use the same native scroll surface. The clip on each column follows
// that viewport, so scrolling never pushes either half of the comparison away.
if (typeof document !== 'undefined') document.addEventListener('scroll', ({target}) => {
  if (!target.classList?.contains('diff-body')) return
  const x = target.scrollLeft + 'px'
  if (target.style.getPropertyValue('--df-x') !== x) target.style.setProperty('--df-x', x)
}, {capture:true, passive:true})

function cell(mark, numbers, content, anchor = '', action = '') {
  const tone = mark === '+' ? ' df-add' : mark === '-' ? ' df-del' : !mark ? ' df-blank' : ''
  return `<div class="df-cell${tone}"${anchor}><span class="df-gutter">${numbers}<span class="df-sign">${mark}</span>${action}</span><span class="df-source">${content}</span></div>`
}

function hunkButton(kind, index) {
  const label = kind === 'stage' ? '暂存此块' : '取消暂存此块'
  return `<button type="button" class="df-action" data-do="hunk" data-hunk="${index}" title="${label}" aria-label="${label}">${kind === 'stage' ? '+' : '−'}</button>`
}

function folded(skipped, header, section, split) {
  const label=`${skipped} 行未改动`
  const row=`<span>${label}</span><span>${escape(section)}</span>`
  return `<button class="df-hunk" type="button" role="button" data-do="context" tabindex="0" aria-label="展开全文，${label}" title="展开全文 · ${escape(header)}"><span class="df-fold">${row}</span>${split?`<span class="df-fold" aria-hidden="true">${row}</span>`:''}</button>`
}

const sourceFile = /^(?:---|\+\+\+) .+\.(?:[cm]?[jt]sx?|java|kt[s]?|dart|go|rs|php|cs|swift|[ch](?:pp)?|json|vue|scala|groovy|py|rb)["\t]?$/im
const token = /\/\/.*|\/\*.*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|@[a-zA-Z_]\w*|\b(?:abstract|async|await|as|boolean|bool|break|byte|case|catch|char|class|const|continue|def|default|delete|do|double|elif|else|enum|export|extends|false|final|finally|float|for|from|function|fun|if|implements|import|in|instanceof|int|interface|is|let|long|new|null|package|private|protected|public|return|static|string|struct|super|switch|this|throw|throws|true|try|type|typeof|undefined|val|var|void|while|yield)\b|\b\d+(?:\.\d+)?\b/g

// Keep separated word edits independent when tokens still align, falling back
// to the changed span for insertions/deletions. Work is bounded per line.
function ranges(a, b) {
  if (!a || !b || a===b || a.length+b.length>4096) return []
  const x=Array.from(a), y=Array.from(b)
  let start=0, end=0
  while(start<x.length && x[start]===y[start]) start++
  while(end+start<Math.min(x.length,y.length) && x.at(-1-end)===y.at(-1-end)) end++
  const from=x.slice(0,start).join('').length
  const tail=x.slice(x.length-end).join('').length
  const words = text => [...text.slice(from,text.length-tail).matchAll(/\w+|\s+|./gu)]
  const left=words(a), right=words(b)
  if(left.length===right.length && left.length>2 && left.length<=120) {
    const l=[],r=[]
    for(let i=0;i<left.length;i++) {
      if(left[i][0]===right[i][0]) continue
      const first=i
      while(i+1<left.length && left[i+1][0]!==right[i+1][0]) i++
      for(const [parts,list] of [[left,l],[right,r]]) {
        list.push([from+parts[first].index,from+parts[i].index+parts[i][0].length])
      }
    }
    if(l.length>1) return [l,r]
  }
  if(start+end<Math.max(2,Math.min(x.length,y.length)/4)) return []
  return [[[from,a.length-tail]],[[from,b.length-tail]]]
}

function highlight(text, changes, tokens) {
  let index=0
  function fragment(start,end) {
    let output=''
    while(changes?.[index] && changes[index][0]<end) {
      const [from,to]=changes[index]
      const lo=Math.max(start,from), hi=Math.min(end,to)
      if(hi>lo) {
        output+=escape(text.slice(start,lo)) + `<mark>${escape(text.slice(lo,hi))}</mark>`
        start=hi
      }
      if(to>end) break
      index++
    }
    return output+escape(text.slice(start,end))
  }
  if(!tokens || tokens.left<=0 || text.length>2048) return fragment(0,text.length)
  let result='', offset=0
  for(const match of text.matchAll(token)) {
    const c=match[0][0], pos=match.index, end=pos+match[0].length
    const kind = c==='/'?'comment':c==='@'?'annotation':c==='"'||c==="'"?'string':/\d/.test(c)?'number':'keyword'
    result+=fragment(offset,pos) + `<span class="df-${kind}">${fragment(pos,end)}</span>`
    offset=end
    if(--tokens.left<=0) break
  }
  return result+fragment(offset,text.length)
}

function metadata(file) {
  const from = file.match(/^rename from (.+)$/m)
  const to = file.match(/^rename to (.+)$/m)
  const rename = from && to ? note(`已重命名　${from[1]} → ${to[1]}`) : ''
  if (/^(?:Binary files |GIT binary patch|二进制文件)/m.test(file)) {
    return rename + note('二进制文件，无法显示文本差异')
  }
  if (rename) return rename
  if (/^new file mode /m.test(file)) return note('新增空文件')
  if (/^deleted file mode /m.test(file)) return note('已删除空文件')
  return file.trim() ? `<pre class="df-raw">${escape(file)}</pre>` : note('没有可显示的内容差异')
}

export function renderDiff({ patch = '', truncated = false }, split = false, highlightWords = true, hunkAction = '') {
  const output = []
  const budget = {left:20000}
  // Do not offer a write for a hunk whose remaining lines may be hidden.
  const actionable = !truncated && (hunkAction === 'stage' || hunkAction === 'unstage') &&
    patch.split('\n',5002).length<=5001
  let added = 0, removed = 0, displayed = 0, count = 0, hunkIndex = -1
  const files = patch.replaceAll('\r\n', '\n').split(/(?=^diff --(?:git|cc|combined) )/m)
  for (const file of files) {
    if (files.length > 1) output.push(note(file.split('\n', 1)[0]))
    if (/^(?:diff --(?:cc|combined) |@@@+ |\* Unmerged path )/m.test(file)) {
      output.push(note('合并冲突，以下为 Git 原始差异'), `<pre class="df-raw">${escape(file)}</pre>`)
      continue
    }
    const lines = file.split('\n')
    const start = lines.findIndex(line => hunk.test(line))
    if (start === -1) {
      output.push(metadata(file))
      continue
    }
    const syntax = sourceFile.test(file) ? budget : null
    let old=1, current=1, action=''
    const left = [], right = []
    // A change is a run of additions/deletions, not an entire Git hunk.
    function flush() {
      if(!left.length && !right.length) return
      let anchor=` data-change="${count++}" data-hunk="${hunkIndex}"`
      for(let i=0;highlightWords && i<Math.min(left.length,right.length);i++) {
        const [a,b]=ranges(left[i].text,right[i].text)
        left[i].range=a
        right[i].range=b
      }
      function draw(row, attr, control) {
        if(!row) return control ? cell('',number(null),'','',control) : undefined
        const {mark, n, text, eof, range}=row
        const nums=split?number(n):number(mark==='-'?n:null)+number(mark==='+'?n:null)
        return cell(mark, nums, highlight(text,range,syntax)+eof, attr, control)
      }
      if(split) {
        for(let i=0;i<Math.max(left.length,right.length);i++) {
          output.push(pair(draw(left[i]),draw(right[i],'',action),anchor))
          anchor=action=''
        }
      } else {
        for(const row of [...left,...right]) {
          output.push(draw(row,anchor,action))
          anchor=action=''
        }
      }
      left.length = right.length = 0
    }
    if (lines.at(-1) === '') lines.pop()
    for (let i = start; i < lines.length; i++) {
      const line = lines[i]
      if (line[0] === '+') added++
      if (line[0] === '-') removed++
      // A bounded patch can still contain hundreds of thousands of very short lines.
      if (++displayed > 5000) { truncated = true; continue }
      const match = line.match(hunk)
      if (match) {
        flush()
        hunkIndex++
        if(actionable) action=hunkButton(hunkAction,hunkIndex)
        // A zero-length range starts immediately after its line number.
        const before=Number(match[1])+(match[2]==='0'?1:0)
        const after=Number(match[3])+(match[4]==='0'?1:0)
        const skipped=Math.min(before-old, after-current)
        old=before
        current=after
        if(skipped>0) output.push(folded(skipped,line,line.slice(match[0].length),split))
        continue
      }
      const mark = line[0] || ' '
      if (!' +-'.includes(mark)) { flush(); output.push(note(line)); continue }
      const before = mark === '+' ? null : old++
      const after = mark === '-' ? null : current++
      let eof = ''
      if (lines[i + 1]?.startsWith('\\ ')) {
        i++
        eof = '<small class="df-eof">末尾无换行</small>'
      }
      const text=line.slice(1)
      if (mark === '-') left.push({mark, n:before, text, eof})
      else if (mark === '+') right.push({mark, n:after, text, eof})
      else {
        flush()
        const content=highlight(text,null,syntax)+eof
        if(split) output.push(pair(cell(mark,number(before),content),cell(mark,number(after),content)))
        else output.push(cell(mark, number(before) + number(after), content))
      }
    }
    flush()
  }
  const warning = truncated ? note('差异较大，仅显示部分内容。行数统计以已读取的内容为准。') : ''
  const html = `<div class="df-code${split ? ' df-split' : ''}${actionable ? ' df-actions' : ''}">${warning}${output.join('')}</div>`
  return { html, added, removed, count }
}
