import { readFileSync } from 'node:fs'
import ts from 'typescript6'

export const typescriptSourceExtensions = ['.ts', '.tsx', '.cts', '.mts']

interface ModuleReference {
  specifier: string
  viaRequireResolve: boolean
}

function isRequireResolve(expression: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(expression)
    && ts.isIdentifier(expression.expression)
    && expression.expression.text === 'require'
    && expression.name.text === 'resolve'
}

function moduleSpecifier(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return node.moduleReference.expression
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal
  if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
    || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
    return node.arguments[0]
  }
  return undefined
}

export function readTypeScriptImports(file: string): ModuleReference[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest)
  const imports: ModuleReference[] = []
  function visit(node: ts.Node): void {
    const viaRequireResolve = ts.isCallExpression(node) && isRequireResolve(node.expression)
    const specifier = viaRequireResolve ? node.arguments[0] : moduleSpecifier(node)
    if (specifier !== undefined && ts.isStringLiteralLike(specifier)) {
      imports.push({ specifier: specifier.text, viaRequireResolve })
    }
    node.forEachChild(visit)
  }
  visit(source)
  return imports
}
