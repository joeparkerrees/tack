import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stamp } from '../src/stamp.js'

test('stamps intrinsic elements with file:line:col and owner', () => {
  const out = stamp('export function Card() {\n  return <div className="c"><h2>x</h2></div>\n}', 'src/Card.jsx').code
  assert.match(out, /<div data-tack="src\/Card.jsx:2:10" data-tack-c="Card" className="c">/)
  assert.match(out, /<h2 data-tack="src\/Card.jsx:2:29" data-tack-c="Card">/)
})

test('leaves components and existing stamps alone', () => {
  const out = stamp('const A = () => <Foo><Bar.Baz /><p data-tack="keep" /></Foo>', 'a.jsx')
  assert.equal(out, null)
})

test('names arrow components and parses TypeScript', () => {
  const out = stamp('export const Row = ({ n }: { n: number }) => <li>{n}</li>', 'Row.tsx').code
  assert.match(out, /<li data-tack="Row.tsx:1:46" data-tack-c="Row">/)
})
