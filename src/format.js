// Notes → Markdown an agent can act on. Shared by the panel (copy) and the MCP server.

export function formatNotes(notes, { heading = true } = {}) {
  if (!notes.length) return 'No notes.'
  const out = []
  if (heading) out.push(`# Tack notes (${notes.length})`, '')
  for (const note of notes) out.push(formatNote(note), '')
  return out.join('\n').trim()
}

export function formatNote(note) {
  const lines = []
  lines.push(`## #${note.n} · id \`${note.id}\` · ${note.status} · ${note.origin ?? ''}${note.page || '/'}`)

  const last = note.thread?.at(-1)
  for (const msg of note.thread ?? []) {
    lines.push(`${msg.from === 'you' ? '- **you:**' : '- agent:'} ${msg.text.replace(/\n/g, '\n  ')}`)
  }
  if (last?.from === 'agent' && note.status !== 'done') lines.push('- _(waiting on you)_')

  lines.push('', '**Targets**')
  note.targets.forEach((t, i) => {
    const where = t.src ? `\`${t.src}\`` : '_source unknown (no dev source info for this element)_'
    const who = t.component ? ` in \`${t.component}\`` : ''
    const text = t.text ? ` "${t.text}"` : ''
    lines.push(`${i + 1}. \`<${t.tag}>\`${text}${who} at ${where}`)
    lines.push(`   selector: \`${t.selector}\` · ${Math.round(t.rect.width)}×${Math.round(t.rect.height)}`)
    if (t.styles) lines.push(`   styles: ${formatStyles(t.styles)}`)
  })

  if (note.tweaks?.length && !note.variants) {
    lines.push('', '**Live tweaks on target 1** (previewed in the browser, not yet in code; write these into the source)')
    for (const tw of note.tweaks) lines.push(`- \`${tw.prop}\`: ${tw.from} → **${tw.to}**`)
  }

  if (note.variants) {
    const v = note.variants
    const names = v.options.map((o) => o.name).join(', ')
    lines.push('', `**Variants** (${v.kind}): ${names}${v.chosen ? ` · **chosen: ${v.chosen}**` : ' · not chosen yet'}`)
    if (v.chosen && v.kind === 'css') {
      const opt = v.options.find((o) => o.name === v.chosen)
      if (opt) lines.push('```css', opt.css.trim(), '```')
    }
  }
  return lines.join('\n')
}

function formatStyles(st) {
  const parts = []
  const box = (v) => v.replace(/(^|\s)0px/g, '$10').trim()
  if (st.display && st.display !== 'block' && st.display !== 'inline') parts.push(st.display)
  if (st.gap && st.gap !== 'normal') parts.push(`gap ${st.gap}`)
  if (st.padding && box(st.padding) !== '0') parts.push(`padding ${box(st.padding)}`)
  if (st.margin && box(st.margin) !== '0') parts.push(`margin ${box(st.margin)}`)
  parts.push(`font ${st.fontWeight} ${st.fontSize}/${st.lineHeight} ${st.fontFamily.split(',')[0].replace(/"/g, '')}`)
  if (st.letterSpacing && st.letterSpacing !== 'normal') parts.push(`tracking ${st.letterSpacing}`)
  parts.push(`color ${st.color}`)
  if (st.backgroundColor && st.backgroundColor !== 'rgba(0, 0, 0, 0)') parts.push(`bg ${st.backgroundColor}`)
  if (st.borderRadius && st.borderRadius !== '0px') parts.push(`radius ${st.borderRadius}`)
  if (st.border && !st.border.startsWith('0px')) parts.push(`border ${st.border}`)
  if (st.boxShadow && st.boxShadow !== 'none') parts.push(`shadow ${st.boxShadow}`)
  if (st.opacity && st.opacity !== '1') parts.push(`opacity ${st.opacity}`)
  return parts.join(' · ')
}
