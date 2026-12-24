import test from 'node:test'
import assert from 'node:assert/strict'
import { lanes } from '../plugins/openidea-git/public/lanes.js'

const commit = (hash, parents = [], refs = '') => ({ hash, parents, refs })

test('empty, single and detached HEAD histories', () => {
  assert.deepEqual(lanes([]), [])
  const [row] = lanes([commit('a', [], 'HEAD')])
  assert.match(row, /width="26" height="44"/)
  assert.equal(row.match(/<circle/g).length, 2)
  assert.doesNotMatch(row, /<path/)
})

test('merge tracks fork and join across adjacent row boundaries', () => {
  const rows = lanes([
    commit('a', ['b', 'c'], 'HEAD -> main'),
    commit('b', ['d']),
    commit('c', ['d'], 'topic'),
    commit('d')
  ])
  assert.equal(rows.length, 4)
  for (const svg of rows) assert.match(svg, /width="42" height="44"/)
  assert.match(rows[0], /M13 22Q13 [\d.]+ 21 44/)
  assert.match(rows[1], /M21 0Q29 [\d.]+ 29 22/)
  assert.match(rows[2], /M29 22Q29 [\d.]+ 21 44/)
  assert.match(rows[3], /M21 0Q13 [\d.]+ 13 22/)
})

test('wide histories fit the panel and unknown parents terminate at a dashed edge', () => {
  const tips = Array.from({length: 16}, (_, i) => commit(String(i), ['base']))
  const rows = lanes([...tips, commit('base', ['missing'])])
  assert.ok(rows.every(svg => svg.includes('width="130"')))
  assert.match(rows.at(-1), /stroke-dasharray/)
  assert.ok(rows.every(svg => !/NaN|Infinity|undefined/.test(svg)))
})

test('Git-controlled text cannot become SVG markup', () => {
  const hostile = '"><script>alert(1)</script>'
  const rows = lanes([commit('a', [hostile], 'HEAD -> ' + hostile), commit(hostile)])
  assert.doesNotMatch(rows.join(''), /script|alert/)
})
