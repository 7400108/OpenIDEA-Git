import test from 'node:test'
import assert from 'node:assert/strict'
import { renderDiff } from '../plugins/openidea-git/public/diff.js'

const patch = [
  'diff --git a/file b/file', '--- a/file', '+++ b/file',
  '@@ -3,3 +3,2 @@ function <init>()',
  ' context', '--- not a header', '-removed', '+++ not a header',
  '@@ -80 +79 @@', '-original', '\\ No newline at end of file', '+<img src=x onerror="alert(1)">',
  '\\ No newline at end of file', ''
].join('\r\n')

test('unified diff numbers reset per hunk, count code only and escape Git content', () => {
  const { html, added, removed } = renderDiff({ patch })
  assert.deepEqual([added, removed], [2, 3])
  assert.equal(html.match(/class="df-hunk"/g).length, 2)
  assert.match(html, />80<\/span>/)
  assert.match(html, />79<\/span>/)
  assert.match(html, /&lt;init&gt;/)
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/)
  assert.equal(html.match(/末尾无换行/g).length, 2)
  assert.doesNotMatch(html, /<img|<init>|\r/)
})

test('split aligns unequal replacements, including a missing newline', () => {
  const { html, added, removed } = renderDiff({ patch }, true)
  assert.deepEqual([added, removed], [2, 3])
  const pairs = html.split('class="df-pair"').slice(1)
  assert.equal(pairs.length, 4)
  assert.equal(pairs[0].match(/context/g).length, 2)
  assert.match(pairs[1], /<mark>--<\/mark> not a header.*<mark>\+\+<\/mark> not a header/)
  assert.match(pairs[2], /removed.*df-blank/)
  assert.match(pairs[3], /original.*&lt;img/)
})

test('change anchors mark contiguous edit blocks, including multiple edits in one hunk', () => {
  const patch = [
    'diff --git a/file.java b/file.java', '--- a/file.java', '+++ b/file.java',
    '@@ -3,4 +3,5 @@', '-public int n = 6;', '+public int n = 16;', '+// 分支',
    ' same', '-removed', ' same', '+tail',
    '@@ -98 +99 @@', '-a', '+b', '\\ No newline at end of file'
  ].join('\n')
  for (const split of [true,false]) {
    const {html,count}=renderDiff({patch},split)
    assert.equal(count,4)
    assert.deepEqual([...html.matchAll(/data-change="(\d+)"/g)].map(m=>m[1]),['0','1','2','3'])
    assert.deepEqual([...html.matchAll(/data-hunk="(\d+)"/g)].map(m=>m[1]),['0','0','0','1'])
    assert.match(html,/df-keyword">public<\/span>/)
    assert.match(html,/df-number"><mark>1<\/mark>6<\/span>/)
    assert.match(html,/df-comment">\/\/ 分支/)
    assert.match(html,/2 行未改动/)
    const linesOnly=renderDiff({patch},split,false)
    assert.equal(linesOnly.count,count)
    assert.doesNotMatch(linesOnly.html,/<mark>/)
    assert.match(linesOnly.html,/df-number">16<\/span>/)
    assert.match(linesOnly.html,/df-del/)
    assert.match(linesOnly.html,/df-add/)
  }
  assert.equal(renderDiff({patch:'Binary files a/a and b/a differ\n'}).count,0)
})

test('syntax coloring never interprets source as tags or splits surrogate pairs', () => {
  const patch = [
    'diff --git a/a.js b/a.js', '--- a/a.js', '+++ b/a.js', '@@ -1 +1 @@',
    '-const x = "👋 <img onerror=x>";', '+const x = "👍 <img onerror=x>";', ''
  ].join('\n')
  const {html}=renderDiff({patch},true)
  assert.match(html,/<mark>👋<\/mark> &lt;img onerror=x&gt;/)
  assert.match(html,/<mark>👍<\/mark> &lt;img onerror=x&gt;/)
  assert.doesNotMatch(html,/<img/)
})

test('separate edits on a single line do not mark the unchanged text between them', () => {
  const patch = '@@ -1 +1 @@\n-left foo unchanged ratio 22 end\n+left bar unchanged ratio 9 end\n'
  const {html}=renderDiff({patch},true)
  assert.match(html,/<mark>foo<\/mark> unchanged ratio <mark>22<\/mark>/)
  assert.match(html,/<mark>bar<\/mark> unchanged ratio <mark>9<\/mark>/)
})

test('one stage button per Git hunk even for deletion-only and multi-change hunks', () => {
  const patch = [
    '@@ -1,3 +1,3 @@', '-a', '+b', ' unchanged', '-c', '+d',
    '@@ -8 +7,0 @@', '-e',
    '@@ -10,0 +10 @@', '+f'
  ].join('\n')
  for (const split of [false,true]) {
    const {html,count}=renderDiff({patch},split,true,'stage')
    assert.equal(count,4)
    assert.deepEqual([...html.matchAll(/data-do="hunk" data-hunk="(\d+)"/g)].map(m=>m[1]),['0','1','2'])
    assert.equal(html.match(/aria-label="暂存此块"/g).length,3)
    assert.equal(html.match(/role="button" data-do="context" tabindex="0"/g).length,2)
    assert.match(html,/4 行未改动/)
    assert.match(html,/2 行未改动/)
    assert.match(renderDiff({patch},split,true,'unstage').html,/aria-label="取消暂存此块"/)
    assert.doesNotMatch(renderDiff({patch},split).html,/data-do="hunk"/)
    assert.doesNotMatch(renderDiff({patch,truncated:true},split,true,'stage').html,/data-do="hunk"/)
  }
})

test('empty, binary, rename, mode changes and merge conflicts', () => {
  assert.match(renderDiff({ patch: '' }).html, /没有可显示/)
  assert.match(renderDiff({ patch: 'new file mode 100644\n' }).html, /新增空文件/)
  assert.match(renderDiff({ patch: 'Binary files a/a and b/a differ\n' }).html, /二进制/)
  assert.match(renderDiff({ patch: 'rename from <A>\nrename to B&\n' }).html, /&lt;A&gt; → B&amp;/)
  assert.match(renderDiff({ patch: 'old mode 100644\nnew mode 100755\n' }).html, /100755/)
  const conflict = 'diff --cc x\n@@@ -1 -1 +1,5 @@@\n++<<<<<<< HEAD\n++<script>bad()\n'
  const { html, added, removed } = renderDiff({ patch: conflict }, true)
  assert.deepEqual([added, removed], [0, 0])
  assert.match(html, /合并冲突/)
  assert.match(html, /&lt;script&gt;/)
  assert.doesNotMatch(html, /<script>/)
})

test('both server and DOM limits show an explicit truncation notice', () => {
  assert.match(renderDiff({ patch, truncated: true }).html, /仅显示部分/)
  const huge = '@@ -0,0 +1,6000 @@\n' + '+x\n'.repeat(6000)
  const { html, added, removed } = renderDiff({ patch: huge })
  assert.match(html, /仅显示部分/)
  assert.ok(html.match(/df-add/g).length <= 5000)
  assert.deepEqual([added, removed], [6000, 0])
  assert.doesNotMatch(renderDiff({patch:huge},true,true,'stage').html,/data-do="hunk"/)
})
