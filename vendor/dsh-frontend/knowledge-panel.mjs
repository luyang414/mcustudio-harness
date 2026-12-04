import { resolve } from 'node:path'
import ts from 'typescript'
import { replaceOnce } from '../../scripts/dsh-reference-preview.mjs'

const functionName = 'registerKnowledgePanel'
const normalize = path => path.replaceAll('\\', '/')

export const knowledgePanelOverlay = {
  target: 'packages/client/ui-conversation/src/client/apply.ts',
  moduleId: '@deepseek-ai/dsh-client-ui-conversation',
  input: resolve(import.meta.dirname, '../../apps/desktop/renderer/src/mcu/register-knowledge-panel.tsx'),

  apply(source) {
    const anchor = '  const viewTabs ='
    const text = replaceOnce(source, anchor, `  const knowledgePanelHost = globalThis.localDshHost
  if (knowledgePanelHost?.studioDesktop) {
    ${functionName}(ctx, {
      host: knowledgePanelHost, icon: IconBrowseOutlineRegular, projectSessionEntry,
      input: sessionId => inputHub.shell(sessionId),
    })
  }
${anchor}`)
    return `import { ${functionName} } from ${JSON.stringify(normalize(this.input))}\n${text}`
  },

  assertEmitted(files) {
    const chunks = files.filter(file => file.type === 'chunk')
    const input = normalize(this.input)
    if (!chunks.some(chunk => Object.keys(chunk.modules).some(id => normalize(id) === input))) {
      throw new Error(`DSH knowledge panel registration module missing from ${this.moduleId}`)
    }
    let calls = 0
    function visit(node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === functionName) calls++
      ts.forEachChild(node, visit)
    }
    for (const chunk of chunks) {
      visit(ts.createSourceFile(chunk.fileName, chunk.code, ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS))
    }
    if (calls !== 1) throw new Error(`DSH knowledge panel expected one registration call in ${this.moduleId}, found ${calls}`)
  },
}
