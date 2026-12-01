// Stamps every lowercase JSX element with where it was written:
//   <div className="card">  →  <div data-tack="src/Card.tsx:12:5" data-tack-c="Card" className="card">
// Only intrinsic elements get attributes (passing unknown props to components is not safe).
// Components are named by the nearest enclosing function or variable they were written in.

import { parse } from '@babel/parser'
import MagicString from 'magic-string'

const SKIP_KEYS = new Set(['loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments', 'innerComments'])

export function stamp(code, relPath) {
  if (!code.includes('<')) return null
  let ast
  try {
    ast = parse(code, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
      errorRecovery: true,
    })
  } catch {
    return null
  }

  const s = new MagicString(code)
  let touched = 0

  const visit = (node, owner) => {
    if (!node || typeof node.type !== 'string') return
    const nextOwner = ownerName(node) ?? owner

    if (node.type === 'JSXOpeningElement' && node.name.type === 'JSXIdentifier' && /^[a-z]/.test(node.name.name)) {
      const has = node.attributes.some((a) => a.type === 'JSXAttribute' && a.name?.name === 'data-tack')
      if (!has) {
        const { line, column } = node.loc.start
        let attrs = ` data-tack="${relPath}:${line}:${column + 1}"`
        if (owner) attrs += ` data-tack-c="${owner}"`
        s.appendLeft(node.name.end, attrs)
        touched++
      }
    }

    for (const key in node) {
      if (SKIP_KEYS.has(key)) continue
      const child = node[key]
      if (Array.isArray(child)) for (const c of child) visit(c, nextOwner)
      else if (child && typeof child.type === 'string') visit(child, nextOwner)
    }
  }

  visit(ast.program, null)
  if (!touched) return null
  return { code: s.toString(), map: s.generateMap({ hires: 'boundary', source: relPath, includeContent: true }) }
}

function ownerName(node) {
  switch (node.type) {
    case 'FunctionDeclaration':
    case 'ClassDeclaration':
      return node.id?.name && /^[A-Z]/.test(node.id.name) ? node.id.name : null
    case 'VariableDeclarator':
      if (node.id?.type === 'Identifier' && /^[A-Z]/.test(node.id.name)) return node.id.name
      return null
    case 'ExportDefaultDeclaration':
      return node.declaration?.id?.name ?? null
    default:
      return null
  }
}
