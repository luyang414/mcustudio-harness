import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import ts from 'typescript6'
import { describe, expect, it } from 'vitest'

const root = resolve('vendor/dsh-frontend')
const { productLocale, isProductLocale } = await import(pathToFileURL(resolve(root, 'branding.mjs')).href) as {
  productLocale(file: string, source: string): string
  isProductLocale(file: string): boolean
}
const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8')) as { files: Array<{ path: string }> }

describe('desktop product copy over the preserved upstream dictionaries', () => {
  it('warns before probing a custom endpoint over cleartext HTTP', () => {
    const file = 'packages/client/ui-settings-providers/src/client/locales.ts'
    const source = readFileSync(resolve(root, 'source', file), 'utf8')
    const transformed = productLocale(file, source)
    const code = ts.transpileModule(transformed, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
    const context = { exports: {} as Record<string, Record<string, string>> }
    runInNewContext(code, context)
    expect(context.exports.zh!['customServersHint']).toMatch(/HTTP.*明文传输 API 密钥/u)
    expect(context.exports.en!['customServersHint']).toMatch(/HTTP.*API keys in cleartext/u)
  })

  it('uses accurate provider, credential and endpoint copy in every language', () => {
    const file = 'packages/client/ui-settings-models/src/client/locales.ts'
    const source = readFileSync(resolve(root, 'source', file), 'utf8')
    const transformed = productLocale(file, source)
    const code = ts.transpileModule(transformed, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
    // Read the actual exported dictionaries, including their runtime key names.
    const context = { exports: {} as Record<string, Record<string, string>> }
    runInNewContext(code, context)
    for (const language of ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']) {
      const dictionary = context.exports[language]!
      expect(dictionary['deepSeekAccount']).toBeTruthy()
      expect(dictionary['deepSeekBaseUrl']).toBe('https://api.commandcode.ai/provider/v1')
      expect(dictionary['keyHelp']).not.toMatch(/\.env|DSH_HOME|DeepSeek/u)
      expect(dictionary['onboardingDescription']).toContain('McuStudio Harness')
      expect(dictionary['welcomeBody']).not.toContain('0.2')
      expect(Object.values(dictionary).join('\n')).not.toMatch(/\bDSH\b|DeepSeek/u)
    }
    expect(source).toContain('$DSH_HOME/.env')
  })

  it('removes upstream preview hero copy from the empty landing state', () => {
    const file = 'packages/client/ui-conversation/src/client/locales.ts'
    const source = readFileSync(resolve(root, 'source', file), 'utf8')
    const transformed = productLocale(file, source)
    expect(transformed).not.toContain('探索未至之境')
    const code = ts.transpileModule(transformed, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
    const context = { exports: {} as Record<string, Record<string, string>> }
    runInNewContext(code, context)
    expect(context.exports.zh!['hero.headline']).toBe('')
    expect(context.exports.zh!['hero.preview']).toBe('')
  })

  it('removes product names from dictionary values while preserving upstream keys and imports', () => {
    for (const { path } of manifest.files.filter(({ path }) => isProductLocale(path) && !path.includes('/ui-settings-session-log/'))) {
      const original = readFileSync(resolve(root, 'source', path), 'utf8')
      const updated = productLocale(path, original)
      const ast = ts.createSourceFile(path, updated, ts.ScriptTarget.Latest, true)
      const visit = (node: ts.Node) => {
        if (ts.isStringLiteralLike(node) && ((ts.isPropertyAssignment(node.parent) && node.parent.initializer === node)
          || ts.isArrayLiteralExpression(node.parent))) expect(node.text, path).not.toMatch(/\bDSH\b|DeepSeek Harness/u)
        ts.forEachChild(node, visit)
      }
      visit(ast)
      for (const match of original.matchAll(/from ['"]([^'"]+)['"]/gu)) expect(updated).toContain(match[0])
    }
    const internal = "export const en = { 'deepseek-account': 'DSH', model: 'deepseek/deepseek-v4.1-flash' }"
    expect(productLocale('packages/client/example/src/client/locales.ts', internal)).toContain("'deepseek-account': \"McuStudio Harness\"")
    expect(productLocale('packages/client/example/src/client/locales.ts', internal)).toContain("model: 'deepseek/deepseek-v4.1-flash'")
  })
})
