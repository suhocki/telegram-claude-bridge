const STASH_MARK = '\x00'

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function wrapBlockquotes(text) {
  const lines = text.split('\n')
  const out = []
  let buffer = []
  const flush = () => {
    if (buffer.length) {
      out.push(`<blockquote>${buffer.join('\n')}</blockquote>`)
      buffer = []
    }
  }
  for (const line of lines) {
    const m = line.match(/^&gt; ?(.*)$/)
    if (m) {
      buffer.push(m[1])
    } else {
      flush()
      out.push(line)
    }
  }
  flush()
  return out.join('\n')
}

// Telegram's HTML mode has no <table> tag, so a GFM pipe table renders as a monospace <pre> grid.
const TABLE_CELL_SEP_RE = /^:?-+:?$/

function fenceLangOf(line) {
  const m = line.match(/^```([a-zA-Z0-9_+-]*)\s*$/)
  return m ? m[1] : null
}

function splitTableRow(line) {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const cells = []
  let cur = ''
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|'
      i++
      continue
    }
    if (s[i] === '|') {
      cells.push(cur.trim())
      cur = ''
      continue
    }
    cur += s[i]
  }
  cells.push(cur.trim())
  return cells
}

// Wide ranges per UAX #11 (CJK/Hangul/Kana/fullwidth forms/emoji) render as 2 monospace cells.
const WIDE_CODE_POINT_RANGES = [
  [0x1100, 0x115f], [0x2329, 0x232a], [0x2600, 0x27bf], [0x2b00, 0x2bff],
  [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f],
  [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f300, 0x1faff], [0x20000, 0x3fffd],
]
const graphemeSegmenter = new Intl.Segmenter('en', { granularity: 'grapheme' })

function isWideCodePoint(cp) {
  return WIDE_CODE_POINT_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi)
}

// Segments by grapheme (not code point) so a ZWJ/skin-tone emoji sequence counts as one glyph.
function visualWidth(s) {
  let width = 0
  for (const { segment } of graphemeSegmenter.segment(s)) width += isWideCodePoint(segment.codePointAt(0)) ? 2 : 1
  return width
}

function padCell(s, width) {
  const pad = width - visualWidth(s)
  return pad > 0 ? s + ' '.repeat(pad) : s
}

// GFM rows with too few cells get blank fill-ins; rows with too many get the excess dropped.
function renderTableBlock(headerLine, rowLines) {
  const header = splitTableRow(headerLine)
  const rows = rowLines.map(splitTableRow)
  const colCount = header.length
  const widths = header.map(c => visualWidth(c))
  for (const row of rows) {
    for (let c = 0; c < colCount; c++) widths[c] = Math.max(widths[c], visualWidth(row[c] ?? ''))
  }
  const padRow = row => Array.from({ length: colCount }, (_, i) => padCell(row[i] ?? '', widths[i])).join(' | ')
  const sep = widths.map(w => '-'.repeat(w)).join('-+-')
  const lines = [padRow(header), sep, ...rows.map(padRow)]
  return `<pre>${escapeHtml(lines.join('\n'))}</pre>`
}

function isTableSeparatorRow(sepLine, expectedCols) {
  if (!sepLine.includes('-')) return false
  const cells = splitTableRow(sepLine)
  return cells.length === expectedCols && cells.every(c => TABLE_CELL_SEP_RE.test(c))
}

const UNESCAPED_PIPE_RE = /(?<!\\)\|/

// Requires an unescaped-pipe header plus a same-column-count separator, so ordinary prose isn't misread as a table.
function detectTableAt(lines, i) {
  const headerLine = lines[i]
  const sepLine = lines[i + 1]
  if (!headerLine || !UNESCAPED_PIPE_RE.test(headerLine) || sepLine === undefined) return null
  const headerCells = splitTableRow(headerLine)
  if (!isTableSeparatorRow(sepLine, headerCells.length)) return null
  const rowLines = []
  let j = i + 2
  while (j < lines.length && lines[j].trim() !== '' && lines[j].includes('|')) {
    rowLines.push(lines[j])
    j++
  }
  return { headerLine, sepLine, rowLines, next: j }
}

function sweepTableBlocks(text, onTable) {
  const lines = String(text ?? '').split('\n')
  const out = []
  let i = 0
  while (i < lines.length) {
    const table = detectTableAt(lines, i)
    if (table) {
      out.push(onTable(table))
      i = table.next
      continue
    }
    out.push(lines[i])
    i++
  }
  return out.join('\n')
}

function replaceMarkdownTables(text, stashHtml) {
  return sweepTableBlocks(text, table => stashHtml(renderTableBlock(table.headerLine, table.rowLines)))
}

// No brackets, since [bracket] tags are the prosody-annotation markup syntax (see annotateProsody in lib.mjs).
const TABLE_SPEECH_PLACEHOLDER = 'table data'

// A markdown table read aloud verbatim (padded pipes/dashes) is noise, so this swaps it for a spoken placeholder.
export function stripMarkdownTablesForSpeech(text) {
  return sweepTableBlocks(text, () => TABLE_SPEECH_PLACEHOLDER)
}

const RENDERED_TABLE_SEP_RE = /^[-+]+$/

// The Listen button reads Telegram's own already-rendered message text (our padded " | "/"-+-" grid, not raw markdown pipes), so it needs this separate detector rather than stripMarkdownTablesForSpeech.
export function stripRenderedTableGridsForSpeech(text) {
  const lines = String(text ?? '').split('\n')
  const out = []
  let i = 0
  while (i < lines.length) {
    const header = lines[i]
    const sep = lines[i + 1]
    if (header?.includes(' | ') && sep !== undefined && RENDERED_TABLE_SEP_RE.test(sep)) {
      out.push(TABLE_SPEECH_PLACEHOLDER)
      let j = i + 2
      while (j < lines.length && lines[j].includes(' | ')) j++
      i = j
      continue
    }
    out.push(header)
    i++
  }
  return out.join('\n')
}

function richTextToPlain(richText) {
  if (richText == null) return ''
  if (typeof richText === 'string') return richText
  if (Array.isArray(richText)) return richText.map(richTextToPlain).join('')
  if (richText.text !== undefined) return richTextToPlain(richText.text)
  // RichTextCustomEmoji has no `text` field, only this fallback label for the emoji itself.
  if (typeof richText.alternative_text === 'string') return richText.alternative_text
  return ''
}

function richBlocksToPlain(blocks) {
  return (blocks ?? []).map(richBlockToPlain).join('\n')
}

function richBlockToPlain(block) {
  switch (block?.type) {
    case 'table':
      return TABLE_SPEECH_PLACEHOLDER
    case 'blockquote':
      return richBlocksToPlain(block.blocks)
    case 'expandable_blockquote':
    case 'heading':
      return richTextToPlain(block.text)
    case 'details':
      return [richTextToPlain(block.summary), richBlocksToPlain(block.blocks)].filter(Boolean).join('\n')
    case 'mathematical_expression':
      return block.expression ?? ''
    case 'list':
      return (block.items ?? []).map(item => richBlocksToPlain(item.blocks)).join('\n')
    default:
      return richTextToPlain(block?.text)
  }
}

// A message sent via sendRichMessage carries its content in rich_message.blocks instead of the classic text field, so the Listen button (which reads back Telegram's own message object) needs this instead of a plain string.
export function richMessageToSpeechText(richMessage) {
  return (richMessage?.blocks ?? []).map(richBlockToPlain).filter(Boolean).join('\n\n')
}

export function markdownToTelegramHtml(text) {
  const stash = []
  const stashHtml = html => {
    const token = `${STASH_MARK}${stash.length}${STASH_MARK}`
    stash.push(html)
    return token
  }

  let work = String(text ?? '').replace(/```(?:([a-zA-Z0-9_+-]+)\n|\n)?([\s\S]*?)```/g, (_, lang, code) => {
    const escaped = escapeHtml(code.replace(/\n$/, ''))
    const html = lang ? `<pre><code class="language-${escapeHtml(lang)}">${escaped}</code></pre>` : `<pre>${escaped}</pre>`
    return stashHtml(html)
  })

  work = replaceMarkdownTables(work, stashHtml)

  work = work.replace(/`([^`\n]+)`/g, (_, code) => stashHtml(`<code>${escapeHtml(code)}</code>`))

  work = escapeHtml(work)

  const noMark = c => `[^${c}\\n${STASH_MARK}]`
  work = work.replace(new RegExp(`(?<![\\w*])\\*\\*(${noMark('*')}+?)\\*\\*(?![\\w*])`, 'g'), '<b>$1</b>')
  work = work.replace(new RegExp(`(?<![\\w*])\\*(${noMark('*')}+?)\\*(?![\\w*])`, 'g'), '<i>$1</i>')
  work = work.replace(new RegExp(`(?<![\\w_])_(${noMark('_')}+?)_(?![\\w_])`, 'g'), '<i>$1</i>')
  work = work.replace(new RegExp(`(?<!~)~~(${noMark('~')}+?)~~(?!~)`, 'g'), '<s>$1</s>')
  work = work.replace(
    new RegExp(`\\[([^\\]\\n${STASH_MARK}]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)`, 'g'),
    (_, label, url) => `<a href="${url.replace(/"/g, '&quot;')}">${label}</a>`,
  )

  work = wrapBlockquotes(work)

  work = work.replace(new RegExp(`${STASH_MARK}(\\d+)${STASH_MARK}`, 'g'), (_, i) => stash[Number(i)])

  return work
}

// Groups a table's lines into one queue entry so the chunker below doesn't split mid-table.
function toLogicalLines(lines) {
  const out = []
  let insideFence = false
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (fenceLangOf(line) !== null) {
      insideFence = !insideFence
      out.push(line)
      i++
      continue
    }
    if (!insideFence) {
      const table = detectTableAt(lines, i)
      if (table) {
        out.push([table.headerLine, table.sepLine, ...table.rowLines].join('\n'))
        i = table.next
        continue
      }
    }
    out.push(line)
    i++
  }
  return out
}

// Regroups by whole rows (repeating header/separator on each piece) instead of splitToFit's raw character split, which would lose the header past the first piece and stop being a table at all.
function splitTableRowsToFit(tableText, limit) {
  const [header, sep, ...rows] = tableText.split('\n')
  const build = rs => [header, sep, ...rs].join('\n')
  const pieces = []
  let start = 0
  while (start < rows.length) {
    let lo = start + 1
    let hi = rows.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (markdownToTelegramHtml(build(rows.slice(start, mid))).length <= limit) lo = mid
      else hi = mid - 1
    }
    pieces.push(build(rows.slice(start, lo)))
    start = lo
  }
  if (!pieces.length) pieces.push(build([]))
  return pieces
}

export function markdownToTelegramHtmlChunks(text, limit = 4096) {
  const src = String(text ?? '')
  if (!src) return []

  const render = (lns, openLang) =>
    markdownToTelegramHtml(openLang !== null ? [...lns, '```'].join('\n') : lns.join('\n'))
  const renderAlone = (piece, lang) => (lang !== null ? render([`\`\`\`${lang}`, piece], lang) : render([piece], null))

  const splitToFit = (line, lang) => {
    if (renderAlone(line, lang).length <= limit) return [line]
    let lo = 1
    let hi = line.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (renderAlone(line.slice(0, mid), lang).length <= limit) lo = mid
      else hi = mid - 1
    }
    const head = line.slice(0, lo)
    const rest = line.slice(lo)
    return rest ? [head, ...splitToFit(rest, lang)] : [head]
  }

  const isEmptyFenceBuffer = lns => lns.length > 0 && lns.every(l => fenceLangOf(l) !== null)

  const queue = toLogicalLines(src.split('\n'))
  const chunks = []
  let bufLines = []
  let fenceLang = null

  const flush = () => {
    if (!isEmptyFenceBuffer(bufLines)) chunks.push(render(bufLines, fenceLang))
    bufLines = fenceLang !== null ? [`\`\`\`${fenceLang}`] : []
  }

  while (queue.length) {
    const line = queue.shift()
    const isFenceMarker = fenceLangOf(line) !== null
    const nextFenceLang = isFenceMarker ? (fenceLang === null ? fenceLangOf(line) : null) : fenceLang

    if (renderAlone(line, nextFenceLang).length > limit) {
      if (bufLines.length) flush()
      fenceLang = nextFenceLang
      const lineRows = line.split('\n')
      const wholeTable = fenceLang === null ? detectTableAt(lineRows, 0) : null
      const rawPieces = wholeTable && wholeTable.next === lineRows.length ? splitTableRowsToFit(line, limit) : [line]
      for (const rawPiece of rawPieces) {
        if (renderAlone(rawPiece, fenceLang).length <= limit) chunks.push(renderAlone(rawPiece, fenceLang))
        else for (const piece of splitToFit(rawPiece, fenceLang)) chunks.push(renderAlone(piece, fenceLang))
      }
      bufLines = fenceLang !== null ? [`\`\`\`${fenceLang}`] : []
      continue
    }

    const candidate = [...bufLines, line]
    if (bufLines.length && render(candidate, nextFenceLang).length > limit) {
      flush()
      queue.unshift(line)
      continue
    }

    bufLines = candidate
    fenceLang = nextFenceLang
  }

  if (bufLines.length) {
    if (!isEmptyFenceBuffer(bufLines)) chunks.push(render(bufLines, fenceLang))
    else if (!chunks.length) chunks.push(render(bufLines, fenceLang))
  }
  return chunks
}

// Drops whole lines from the front until what's left fits — always HTML-safe since the
// input here is already-escaped plain text with no tags that a truncation could break.
function tailPlainTextLines(text, limit) {
  // guard against `limit <= 0` explicitly: `slice(-0)` is `slice(0)` in JS (returns the
  // whole string instead of nothing), so the natural-looking fallback below would
  // silently violate a zero/negative limit rather than truncating to it
  if (limit <= 0) return ''
  if (text.length <= limit) return text
  const lines = text.split('\n')
  let acc = ''
  for (let i = lines.length - 1; i >= 0; i--) {
    const candidate = acc ? `${lines[i]}\n${acc}` : lines[i]
    if (candidate.length > limit) break
    acc = candidate
  }
  return acc || lines[lines.length - 1].slice(-limit)
}

// MarkdownV2 reserved set plus $ (this file's mathematical_expression block hints at non-MarkdownV2 syntax too); no ">" since escapeHtml below already turns it into "&gt;".
const MARKDOWN_RESERVED_RE = /[_*[\]()~`#+=|{}.!$\\-]/g

function wrapPlainInline(text) {
  return escapeHtml(text).replace(/\s*\n\s*/g, ' ').replace(MARKDOWN_RESERVED_RE, '\\$&')
}

function longestBacktickRun(s) {
  let longest = 0
  let run = 0
  for (const ch of s) {
    run = ch === '`' ? run + 1 : 0
    if (run > longest) longest = run
  }
  return longest
}

function flattenToolLine(line) {
  return `${line.prefix ?? ''}${line.code ?? ''}${line.suffix ?? ''}`
}

// Fence is one backtick longer than the longest backtick run anywhere in the combined text, 3-backtick floor, so embedded backticks can't close it early.
function wrapCodeBlock(text) {
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(text) + 1))
  return `${fence}\n${text}\n${fence}`
}

// A historyLines() entry is either a plain string (💬/🤔) or a { prefix, code, suffix } tool-call
// triple. Not HTML-escaped: this is the raw line text destined for a merged code block (see
// assembleBody) — a fenced block is opaque to the markdown parser, so Telegram shows its content
// completely literally, and escaping would leak raw "&amp;" into the display.
function rawLine(line) {
  return line !== null && typeof line === 'object' ? flattenToolLine(line) : wrapPlainInline(line)
}

const detailsBlock = (summary, body) => `<details><summary>${summary}</summary>\n\n${body}\n\n</details>`

function renderHistoryEntry(line, full) {
  if (!full) return rawLine(line)
  // A tool-call entry that does carry a `full` never enters the merged code block (isCode below
  // excludes it), so its summary sits in ordinary <summary> prose, not a fence — it needs the same
  // escaping as any other summary line, not the code block's raw text.
  const summary = line !== null && typeof line === 'object' ? wrapPlainInline(flattenToolLine(line)) : wrapPlainInline(line)
  return detailsBlock(summary, escapeHtml(full))
}

// A single "\n" between two block-level entries reads to Telegram's markdown parser as a soft
// break within one paragraph — rendered as a plain space, running every entry together into one
// wrapped, justified block instead of one line each. "\n\n" (a real paragraph break) is what
// already separates live text from history just below; entries need the same treatment.
const ENTRY_SEPARATOR = '\n\n'

// Merges every run of consecutive tool-call lines (isCode[i] true) into one shared fenced block instead of one per line; everything else passes through untouched.
function assembleBody(pieces, isCode) {
  const parts = []
  let i = 0
  while (i < pieces.length) {
    if (!isCode[i]) {
      parts.push(pieces[i])
      i += 1
      continue
    }
    let j = i
    const lines = []
    while (j < pieces.length && isCode[j]) {
      lines.push(pieces[j])
      j += 1
    }
    parts.push(wrapCodeBlock(lines.join('\n')))
    i = j
  }
  return parts.join(ENTRY_SEPARATOR)
}

const TRANSCRIPT_LINE_CHARS = 40
const TRANSCRIPT_INLINE_MAX_LINES = 6
const TRANSCRIPT_PREVIEW_LINES = 2

function estimateLines(text) {
  return text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / TRANSCRIPT_LINE_CHARS)), 0)
}

function transcriptPreview(text) {
  const flat = text.replace(/\s+/g, ' ')
  const max = TRANSCRIPT_LINE_CHARS * TRANSCRIPT_PREVIEW_LINES
  if (flat.length <= max) return flat
  const cut = flat.slice(0, max)
  const sp = cut.lastIndexOf(' ')
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).trimEnd()}…`
}

// One message holding both the voice transcript on top and the live progress below it: up to 6 lines shown inline, longer ones collapse behind a 2-line preview.
export function withTranscriptHeader(transcript, body) {
  const t = String(transcript ?? '').trim()
  if (!t) return body
  const header =
    estimateLines(t) <= TRANSCRIPT_INLINE_MAX_LINES
      ? `🎤 ${escapeHtml(t)}`
      : detailsBlock(`🎤 ${escapeHtml(transcriptPreview(t))}`, escapeHtml(t))
  return body ? `${header}\n\n${body}` : header
}

export function renderRichTranscript(historyLines, liveText, { limit = 30000, fullTexts = [] } = {}) {
  const entries = (historyLines ?? []).map((line, i) => ({ line, full: fullTexts[i] || null })).filter(entry => entry.line)
  const live = String(liveText ?? '').trim()
  if (!entries.length) return (live && tailPlainTextLines(live, limit)) || null

  const liveSeparator = ENTRY_SEPARATOR
  const cappedLive = live ? tailPlainTextLines(live, Math.max(0, limit - liveSeparator.length)) : ''
  const liveSuffix = cappedLive ? `${liveSeparator}${cappedLive}` : ''
  const bodyBudget = limit - liveSuffix.length

  // A tool-call entry with its own `full` renders as a <details> wrapper (see renderHistoryEntry), not a bare code block, so it must stay out of the merge even though its line is an object.
  const isCode = entries.map(e => !e.full && e.line !== null && typeof e.line === 'object')
  const fullDetail = entries.map(e => renderHistoryEntry(e.line, e.full))
  const fullBody = assembleBody(fullDetail, isCode)
  if (fullBody.length <= bodyBudget) return `${fullBody}${liveSuffix}`

  const shortForm = entries.map(e => renderHistoryEntry(e.line, null))
  const degradeLargestExpansionFirst = entries
    .map((e, i) => ({ i, size: fullDetail[i].length - shortForm[i].length }))
    .filter(e => e.size > 0)
    .sort((a, b) => b.size - a.size)
    .map(e => e.i)

  const pieces = [...fullDetail]
  for (const i of degradeLargestExpansionFirst) {
    pieces[i] = shortForm[i]
    const body = assembleBody(pieces, isCode)
    if (body.length <= bodyBudget) return `${body}${liveSuffix}`
  }

  for (let drop = 1; drop < entries.length; drop++) {
    const body = assembleBody(shortForm.slice(drop), isCode.slice(drop))
    if (body.length <= bodyBudget) return `${body}${liveSuffix}`
  }
  return (live && tailPlainTextLines(live, limit)) || null
}

export function htmlToPlainFallback(html) {
  return String(html ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
}
