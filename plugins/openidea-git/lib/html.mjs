import { readFile } from 'node:fs/promises'

const asset = file => readFile(new URL('../public/' + file, import.meta.url), 'utf8')

// The panel uses only named imports from sibling files. Preserve each module's
// private scope without eval, an external bundler, or network-loaded scripts.
async function inlineModule(file) {
  let source = (await asset(file)).replace(/^export /gm, '')
  const imports = /^import \{([\w, ]+)\} from ['"]\.\/([\w-]+\.js)['"];?\r?$/gm
  for (const [line, names, child] of source.matchAll(imports)) {
    const body = await inlineModule(child)
    source = source.replace(line, () => `const {${names}} = (() => {\n${body}\nreturn {${names}}\n})();`)
  }
  return source
}

export async function buildHtml(thread = false) {
  const [template, script, icon] = await Promise.all([
    asset('index.html'), inlineModule('app.js'),
    readFile(new URL('../.codex-plugin/icon.svg', import.meta.url), 'base64')
  ])
  let html = thread ? template.replace('<html ', '<html data-entry="thread" ') : template
  for (const [tag, file] of template.matchAll(/<link rel="stylesheet" href="\/([\w-]+\.css)">/g)) {
    const css = await asset(file)
    html = html.replace(tag, () => `<style>${css}</style>`)
  }
  return html.replace('<script type="module" src="/app.js"></script>',
    () => `<script type="module">${script.replace(/<\/script/gi, '<\\/script')}</script>`)
    .replaceAll('/icon.svg', 'data:image/svg+xml;base64,' + icon)
}
