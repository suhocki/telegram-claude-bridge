import path from 'node:path'

export const DEFAULT_WORKING_STATUS = '⏳ working…'

export function createLineSplitter() {
  let buffer = ''
  return chunk => {
    buffer += chunk
    const parts = buffer.split('\n')
    buffer = parts.pop() ?? ''
    return parts.filter(line => line.trim() !== '')
  }
}

export function parseJsonlLine(line) {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

export function isResultEvent(event) {
  return event?.type === 'result'
}

// claude -p emits its `result` and then stays alive until every background Bash task exits
// (a Chrome started with run_in_background never does), so after a result the bridge arms a
// short exit-grace timer and stops claude itself if it lingers. A fresh `system/init` means a
// background task finished and claude started a follow-up turn on its own, so the timer is
// dropped and that turn's own result re-arms it.
export function lingerTimerAction(event) {
  if (isResultEvent(event)) return 'arm'
  if (event?.type === 'system' && event.subtype === 'init') return 'disarm'
  return null
}

// every stream-json event carries session_id, not just the final `result` one a hard kill may prevent from ever arriving
export function extractSessionId(event) {
  return typeof event?.session_id === 'string' && event.session_id ? event.session_id : null
}

export function extractToolUseBlocks(event) {
  if (event?.type !== 'assistant') return []
  const content = event.message?.content
  if (!Array.isArray(content)) return []
  return content
    .filter(block => block?.type === 'tool_use' && typeof block.id === 'string')
    .map(block => ({ id: block.id, name: block.name, input: block.input }))
}

export function extractTextDelta(event) {
  if (event?.type !== 'stream_event') return null
  const inner = event.event
  if (inner?.type !== 'content_block_delta') return null
  if (inner.delta?.type !== 'text_delta') return null
  return typeof inner.delta.text === 'string' ? inner.delta.text : null
}

export function extractThinkingDelta(event) {
  if (event?.type !== 'stream_event') return null
  const inner = event.event
  if (inner?.type !== 'content_block_delta') return null
  if (inner.delta?.type !== 'thinking_delta') return null
  return typeof inner.delta.thinking === 'string' ? inner.delta.thinking : null
}

// A subagent's own thinking/text turns never arrive as incremental `stream_event` deltas
// (only its tool_use/tool_result do) — they're only ever relayed as complete blocks on
// its `assistant` snapshot event, batched all at once. The root turn's own thinking/text
// already streams live via extractTextDelta/extractThinkingDelta, so this only needs to
// apply to events carrying a parent_tool_use_id (i.e. a subagent's own turn), or the
// same content would render twice.
export function extractAssistantContentBlocks(event) {
  if (event?.type !== 'assistant') return []
  if (event.parent_tool_use_id == null) return []
  const content = event.message?.content
  if (!Array.isArray(content)) return []
  return content
    .filter(block => block?.type === 'text' || block?.type === 'thinking')
    .map(block => ({ kind: block.type, text: block.type === 'thinking' ? block.thinking : block.text }))
}

// tool_result blocks come back as a `user` message once a tool finishes running
export function extractToolResults(event) {
  if (event?.type !== 'user') return []
  const content = event.message?.content
  if (!Array.isArray(content)) return []
  return content
    .filter(block => block?.type === 'tool_result' && typeof block.tool_use_id === 'string')
    .map(block => ({ id: block.tool_use_id, isError: Boolean(block.is_error), text: toolResultText(block.content) }))
}

function toolResultText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(c => (c?.type === 'text' && typeof c.text === 'string' ? c.text : '')).join('\n')
}

// The subagent-launching tool is named "Agent" in claude -p's stream-json output
// (verified against a real captured run — not "Task", despite that being the more
// commonly assumed name).
export const SUBAGENT_TOOL_NAME = 'Agent'

// Which tool_use blocks in this event are a subagent call not already being
// tracked — i.e. ones that need their own placeholder message started.
export function extractNewSubagentBlocks(event, alreadyTrackedIds) {
  return extractToolUseBlocks(event).filter(
    block => block.name === SUBAGENT_TOOL_NAME && !alreadyTrackedIds.has(block.id)
  )
}

// Which currently-tracked subagent ids just finished (their tool_result came back) —
// i.e. ones whose placeholder message should now be deleted.
export function extractFinishedSubagentIds(event, trackedIds) {
  return extractToolResults(event)
    .map(result => result.id)
    .filter(id => trackedIds.has(id))
}

const TOOL_SUMMARY_KEYS = {
  Bash: 'command',
  Edit: 'file_path',
  Write: 'file_path',
  Read: 'file_path',
  NotebookEdit: 'notebook_path',
  Glob: 'pattern',
  Grep: 'pattern',
  WebFetch: 'url',
  WebSearch: 'query',
  Agent: 'description',
}

const PATH_SUMMARY_TOOLS = new Set(['Edit', 'Write', 'Read', 'NotebookEdit'])

export function summarizeToolInput(name, input) {
  const key = TOOL_SUMMARY_KEYS[name]
  if (!key) return null
  const raw = input?.[key]
  if (raw == null || raw === '') return null
  const value = String(raw)
  return PATH_SUMMARY_TOOLS.has(name) ? path.basename(value) : value
}

export function truncateStatus(text, maxLen = 60) {
  const t = String(text ?? '')
  if (t.length <= maxLen) return t
  return `${t.slice(0, maxLen - 1).trimEnd()}…`
}

// The "Label: summary…" body rendered for a tool line. When there's an actual value (command/path/pattern/etc.) worth showing, it's returned as a { prefix, code, suffix } triple instead of a plain string, so the renderer can set the whole thing off as its own code block.
function formatToolBody(name, input, maxLen = 60) {
  const label = name || 'tool'
  const summary = summarizeToolInput(name, input)
  if (!summary) return `${label}…`
  const truncated = truncateStatus(summary, maxLen)
  const suffix = truncated.endsWith('…') ? '' : '…'
  return { prefix: `${label}: `, code: truncated, suffix }
}

function flattenToolBody(body) {
  return typeof body === 'string' ? body : `${body.prefix}${body.code}${body.suffix}`
}

export function formatTextPreviewStatus(text, maxLen = 80) {
  const t = String(text ?? '').trim()
  if (!t) return null
  return `✍️ ${truncateStatus(t, maxLen)}`
}

// Rough chars-per-rendered-line at Telegram's default mobile width, used only to tell
// "fits without truncation", "fits truncated to one plain line", and "needs an actual
// collapsible section" apart — not meant to be pixel-exact.
const LINE_CHARS = 40
const HISTORY_LINE_MAX_CHARS = LINE_CHARS * 2 // 80: the always-visible prefix once a checkpoint needs to actually collapse
const NO_TRUNCATE_CHARS = LINE_CHARS * 3 // 120: short enough to show as-is, no ellipsis, no collapse
const TRUNCATE_ONLY_CHARS = LINE_CHARS * 4 // 160: still not worth collapsing — truncate to NO_TRUNCATE_CHARS with an ellipsis instead

// Splits frozen 💬/🤔 text into what's always visible ("line") and, only when a real
// collapsible section is warranted, the rest to reveal on expand ("full"). "full" is the
// continuation past "line", never a repeat of it — the reader has already seen "line".
function splitCheckpointText(trimmed) {
  const hasBreak = trimmed.includes('\n')
  if (!hasBreak && trimmed.length <= NO_TRUNCATE_CHARS) return { line: trimmed, full: null }
  if (!hasBreak && trimmed.length <= TRUNCATE_ONLY_CHARS) return { line: truncateStatus(trimmed, NO_TRUNCATE_CHARS), full: null }

  const headRaw = trimmed.slice(0, HISTORY_LINE_MAX_CHARS)
  const remainder = trimmed.slice(headRaw.length).trim()
  if (remainder) return { line: `${headRaw.trimEnd()}…`, full: remainder }

  // Nothing was actually truncated away (a short-but-multiline text, e.g. "Done.\nNext: X.") —
  // the single-row summary still collapses its embedded newline to a space, so it still needs
  // a companion, just the whole text rather than a continuation, to recover the line break.
  return { line: headRaw, full: hasBreak ? trimmed : null }
}

// How many "still working" lines (tool calls + frozen thinking) stay visible below the last checkpoint before the oldest ones scroll off.
export const MAX_EPHEMERAL_LINES = 6
// Same idea for frozen 💬 checkpoints themselves — without a cap, a long-running turn's live status grows without bound.
export const MAX_CHECKPOINT_LINES = 6

// entry.state (⏳/✅/❌) tracks tool completion internally (see ingest() below) but is not rendered — it just churned space flipping to ✅ a tick later with no new information.
function renderEphemeral(entry) {
  if (entry.kind === 'thinking') return entry.text
  return formatToolBody(entry.name, entry.input)
}

// Parallels renderEphemeral, index-for-index: the untruncated text behind a thinking line, or null for anything else.
function ephemeralFullText(entry) {
  return entry.kind === 'thinking' ? entry.full : null
}

export function formatIdle(ms) {
  const sec = Math.floor(ms / 5000) * 5 // 5 s buckets keep the edit rate low
  if (sec < 5) return ''
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`
}

// Start and end of the last non-empty output line, so a long line still shows both ends.
export function summarizeOutput(text, head = 22, tail = 32) {
  const lines = String(text ?? '').split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const line = lines[lines.length - 1]
  if (!line) return ''
  if (line.length <= head + tail + 3) return line
  return `${line.slice(0, head).trimEnd()}…${line.slice(-tail).trimStart()}`
}

// Only frozen *text* segments (💬, for a human) become permanent checkpointLines; tool calls and frozen thinking are ephemeral and collapse away on the next checkpoint.
export function createProgressTracker(
  initialStatus = DEFAULT_WORKING_STATUS,
  {
    renderTranscript,
    maxEphemeralLines = MAX_EPHEMERAL_LINES,
    maxCheckpointLines = MAX_CHECKPOINT_LINES,
    initialCheckpointLines = [],
    now = Date.now,
    heartbeat = false,
  } = {}
) {
  const seenToolIds = new Set()
  const checkpoints = []
  let ephemeral = []
  let liveText = ''
  let liveKind = null // 'thinking' | 'text' | null
  let status = initialStatus
  let snapshotCache = { text: status }
  // heartbeat footer: tail of the last tool output + time since the last stream event, so a quiet stretch still visibly moves
  let lastActivityAt = now()
  let lastOutput = ''
  let toolRunning = false
  let footerShown = null

  // a seed is a plain string (old persisted state.json data, or the classic path's own checkpointHistory) or a { line, full } entry (this tracker's own historySnapshot()) — both are accepted so nothing crashes on a pre-upgrade persisted turn.
  for (const seed of initialCheckpointLines) pushCheckpoint(seed?.line ?? seed, seed?.full ?? null)
  if (checkpoints.length) commit()

  function pushBounded(array, maxLen, item) {
    if (array.length >= maxLen) array.shift()
    array.push(item)
  }

  function pushEphemeral(entry) {
    pushBounded(ephemeral, maxEphemeralLines, entry)
  }

  function pushCheckpoint(line, full = null) {
    pushBounded(checkpoints, maxCheckpointLines, { line, full })
  }

  // shared by freezeLive (a live-accumulated delta stream going quiet) and the
  // complete-block path below (a subagent's batched assistant turn, which never
  // streamed deltas in the first place)
  function commitFrozenText(kind, trimmed) {
    if (!trimmed) return
    const { line, full } = splitCheckpointText(trimmed)
    if (kind === 'thinking') {
      pushEphemeral({ kind: 'thinking', text: `🤔 ${line}`, full })
    } else {
      pushCheckpoint(`💬 ${line}`, full)
      ephemeral = [] // a checkpoint is the summary of everything that led to it — collapse the rest
    }
  }

  function freezeLive() {
    commitFrozenText(liveKind, liveText.trim())
    liveText = ''
    liveKind = null
  }

  function liveDisplayText() {
    if (!liveText) return ''
    return liveKind === 'thinking' ? `🤔 thinking…\n${liveText}` : liveText
  }

  function footerLine() {
    if (!heartbeat || liveText.trim()) return null // streaming text is its own proof of life
    if (!checkpoints.length && !ephemeral.length) return null
    const idle = formatIdle(now() - lastActivityAt)
    const out = summarizeOutput(lastOutput) // while a tool runs this is the previous command's tail
    const state = toolRunning ? (idle ? `running ${idle}` : 'running') : idle ? `${idle} ago` : ''
    if (!out && !state) return null
    return { prefix: '↳ ', code: out || (toolRunning ? '…' : '(no output)'), suffix: state ? ` · ${state}` : '' }
  }

  function historyLines() {
    const lines = [...checkpoints.map(c => c.line), ...ephemeral.map(renderEphemeral)]
    const footer = footerLine()
    footerShown = footer ? flattenToolBody(footer) : null
    if (footer) lines.push(footer)
    return lines
  }

  // historyLines() entries may be { prefix, code, suffix } triples (a tool-call line's
  // renderTranscript-only monospace shape) — this plain-text fallback path has no notion of
  // monospace spans, so it flattens those back into one string.
  function plainHistoryLines() {
    return historyLines().map(flattenToolBody)
  }

  // Index-aligned with historyLines(): the full untruncated text behind a thinking/said line, or null where there is none.
  function historyFullTexts() {
    const fulls = [...checkpoints.map(c => c.full), ...ephemeral.map(ephemeralFullText)]
    if (footerShown) fulls.push(null)
    return fulls
  }

  function defaultRender() {
    const preview = liveText.trim()
      ? liveKind === 'thinking'
        ? `🤔 ${truncateStatus(liveText.trim(), HISTORY_LINE_MAX_CHARS)}`
        : formatTextPreviewStatus(liveText)
      : null
    return truncateStatus([...plainHistoryLines(), preview].filter(Boolean).join('\n'), 2000)
  }

  function commit() {
    const rendered = renderTranscript ? renderTranscript(historyLines(), liveDisplayText(), historyFullTexts()) : defaultRender()
    // renderTranscript can legitimately return null (e.g. nothing fits the budget this
    // tick) — treat that the same as "nothing new to report" rather than letting null
    // overwrite a perfectly good prior status (and leak downstream into an edit)
    if (rendered == null) return null

    status = rendered
    snapshotCache = { text: status }
    return status
  }

  function ingest(event) {
    let changed = false
    lastActivityAt = now()

    for (const block of extractAssistantContentBlocks(event)) {
      const trimmed = String(block.text ?? '').trim()
      if (!trimmed) continue
      freezeLive()
      commitFrozenText(block.kind, trimmed)
      changed = true
    }

    for (const block of extractToolUseBlocks(event)) {
      if (seenToolIds.has(block.id)) continue
      seenToolIds.add(block.id)
      toolRunning = true
      freezeLive()
      pushEphemeral({ kind: 'tool', id: block.id, name: block.name, input: block.input, state: '⏳' })
      changed = true
    }

    // entry.state is bookkeeping only now (not rendered) — must not set `changed`, or every tool completion would force a wasted same-text editMessageText call.
    for (const result of extractToolResults(event)) {
      toolRunning = false
      if (result.text) lastOutput = result.text
      const entry = ephemeral.find(e => e.kind === 'tool' && e.id === result.id)
      if (!entry || entry.state !== '⏳') continue // scrolled off, unknown, or already marked — nothing to do
      entry.state = result.isError ? '❌' : '✅'
    }

    const thinkingDelta = extractThinkingDelta(event)
    if (thinkingDelta) {
      if (liveKind !== 'thinking') freezeLive()
      liveKind = 'thinking'
      liveText += thinkingDelta
      changed = true
    }

    const textDelta = extractTextDelta(event)
    if (textDelta) {
      if (liveKind !== 'text') freezeLive()
      liveKind = 'text'
      liveText += textDelta
      changed = true
    }

    if (!changed) return null
    return commit()
  }

  function current() {
    return status
  }

  // stable object reference across ticks unless ingest() actually changed something,
  // so createStatusUpdater's `latest === lastSent` dedupe keeps working with this shape too
  function snapshot() {
    const footer = footerLine()
    const flat = footer ? flattenToolBody(footer) : null
    if (flat !== footerShown) commit()
    return snapshotCache
  }

  // freezes any trailing live text first, so a tracker snapshotted right before being discarded doesn't lose whatever was mid-stream; { line, full } entries, not plain strings, so a seeded fallback/resume can still expand what this tracker already captured.
  function historySnapshot() {
    freezeLive()
    return checkpoints.map(c => ({ line: c.line, full: c.full }))
  }

  return { ingest, current, snapshot, historySnapshot }
}

// Shared across every controller writing to the same chat (root + all its parallel
// subagent placeholders), so a 429 on any one of them pauses every other concurrent
// edit loop too, instead of leaving siblings to keep hammering an already-rate-limited
// chat. Plain wall-clock time, not tick-counting, since it's read by independently
// ticking timers with no shared cadence to count in.
export function createChatRateGate() {
  let pausedUntilMs = 0
  return {
    isPaused: () => Date.now() < pausedUntilMs,
    pauseFor(ms) {
      pausedUntilMs = Math.max(pausedUntilMs, Date.now() + ms)
    },
  }
}

export function createStatusUpdater({ getStatus, onUpdate, initialStatus = DEFAULT_WORKING_STATUS, intervalMs = 3000, sharedGate = null }) {
  let alive = true
  let lastSent = initialStatus
  let skipTicks = 0
  const timer = setInterval(() => {
    if (!alive) return
    if (sharedGate?.isPaused()) return
    if (skipTicks > 0) {
      skipTicks -= 1
      return
    }
    const latest = getStatus()
    if (latest === lastSent) return
    lastSent = latest
    onUpdate(latest)
  }, intervalMs)

  return {
    stop() {
      if (!alive) return
      alive = false
      clearInterval(timer)
    },
    // back off after a rate-limit response (e.g. Telegram's 429 retry_after) by
    // skipping however many ticks roughly cover the requested wait, and — if this
    // updater shares a chat-level gate — pausing every sibling controller too
    pauseFor(ms) {
      // with a shared gate, route pausing through it exclusively — otherwise this
      // controller's own skipTicks sits frozen (never decremented) for as long as the
      // gate itself is paused, then resumes counting down afterwards, roughly doubling
      // the pause on whichever controller happened to trigger it
      if (sharedGate) sharedGate.pauseFor(ms)
      else skipTicks = Math.max(skipTicks, Math.ceil(ms / intervalMs))
    },
    get alive() {
      return alive
    },
  }
}
