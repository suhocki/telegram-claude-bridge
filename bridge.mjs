#!/usr/bin/env node
// Standalone Telegram <-> Claude Code bridge. Does NOT use `claude --channels`
// (blocked by org policy on the enterprise account) — just polls the Telegram
// Bot API directly and shells out to `claude -p --resume <session>` per message.

import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  appendFileSync,
  statSync,
  rmSync,
  readdirSync,
  copyFileSync,
  realpathSync,
  openSync,
  closeSync,
  readSync,
  unlinkSync,
} from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { homedir, freemem, totalmem } from 'node:os'
import { fileURLToPath } from 'node:url'
import { resolveAnthropicApiKey } from './keychain-key.mjs'
import {
  sanitizeAttr,
  createKeyedQueue,
  threadKey,
  resolveThreadId,
  parseThreadKey,
  threadIdParam,
  classifyCommand,
  buildChannelPrompt,
  normalizeSession,
  mergeCapturedSessionId,
  accumulateSessionCost,
  crossedCostThreshold,
  buildCostWarning,
  formatStatusText,
  evaluateRiskyGuard,
  buildRiskyCommandWarning,
  resolveMessageMeta,
  extractAttachment,
  extractReplyToMessageId,
  extractQuotedText,
  resolveJoinedReplyContext,
  resolveBatchReplyContext,
  buildAttachmentCaption,
  buildAttachmentsCaption,
  buildMultiAttachmentAttrs,
  buildJoinAttachmentMediaGroup,
  resolveReactionMessageIds,
  mergeMediaGroupMessages,
  rebuildEditedMediaGroupMessage,
  resolveEditedMessageForTurn,
  isServiceMessage,
  exceedsAttachmentLimit,
  buildInboxFilename,
  MAX_ATTACHMENT_BYTES,
  pickOutboundSendMethod,
  partitionAttachmentPaths,
  chunkPaths,
  buildMediaGroupPayload,
  assertSendablePath,
  buildOutboundAttachmentInstructions,
  combineSystemPrompts,
  buildReplyCallsFromChunks,
  buildRichReplyCall,
  buildReactionMarkerInstructions,
  buildCheckinMarkerInstructions,
  buildNoReplyMarkerInstructions,
  buildJobMarkerInstructions,
  buildCheckinFollowupPrompt,
  shouldRenameTopic,
  shouldAttemptTopicRename,
  buildTopicTitlePrompt,
  sanitizeTopicTitle,
  extractResponseMarkers,
  shouldRetryEmptyResult,
  MAX_EMPTY_RESULT_RETRIES,
  checkinChainExceeded,
  CHECKIN_MAX_CHAINED_HOPS,
  mergePendingCheckin,
  buildSetMessageReactionParams,
  RECEIPT_REACTION,
  ERROR_REACTION,
  isMessageGoneError,
  queuedMessageKey,
  mediaGroupMembers,
  buildChildEnv,
  expandHome,
  DEFAULT_WHISPER_BIN,
  DEFAULT_WHISPER_MODEL_PATH,
  DEFAULT_WHISPER_LANGUAGE,
  buildFfmpegConvertArgs,
  buildWhisperArgs,
  parseWhisperTranscript,
  buildVoiceTranscriptText,
  buildTranscriptQuoteHtml,
  buildCancelKeyboard,
  buildContinueKeyboard,
  buildListenKeyboard,
  selectPreviousThreadKey,
  shouldOfferBack,
  buildMovedMessage,
  buildMovedFallbackHtml,
  MOVED_NOTE_TEXT,
  parseCallbackData,
  getModelConfig,
  setModelConfigField,
  isValidModelConfigValue,
  buildModelConfigArgs,
  buildConfigPinText,
  buildConfigKeyboard,
  buildConfigPinRenderKey,
  classifyConfigPinSyncError,
  parseConfigCallbackData,
  buildContinuePrompt,
  buildJoinedPromptText,
  isJoinableMessage,
  resolveJoinFragmentText,
  buildPlaceholderEditParams,
  buildWorkingPlaceholderParams,
  parseTelegramEditError,
  capCheckpointHistoryFullText,
  parseVoiceToggleCommand,
  setVoiceReplyPreference,
  isVoiceReplyEnabled,
  buildVoiceToggleReply,
  resolveSpeechText,
  truncateForSpeech,
  resolveVoiceReplyConfig,
  buildVoiceReplyRequestOptions,
  buildProsodyAnnotationPrompt,
  annotationPreservesText,
  buildOutboxFilename,
  buildFishVoiceListUrl,
  parseFishVoiceListResponse,
  resolveFishVoiceLabel,
  resolveActiveFishVoiceId,
  parseFishVoiceCallbackData,
  parseFishVoicesPageCallbackData,
  buildFishVoicesKeyboard,
  markSelectedFishVoiceButton,
  extractCallbackButtonTitle,
  FISH_VOICES_PAGE_SIZE,
  isGroupChatType,
  resolveGroupPolicy,
  isCallbackQueryAuthorized,
  resolveButtonsModulePath,
  createButtonsModuleLoader,
  handleUnrecognizedCallback,
  shouldHandleGroupMessage,
  buildBotIdentity,
  buildBotMenuCalls,
  TELEGRAM_ALLOWED_UPDATES,
  appendTurn,
  buildMediaGroupBufferKey,
  findBufferedMessageIndex,
  findTurnIndexByMessageId,
  findTurnIndexByBotMessageId,
  collectBotMessageIdsFrom,
  buildSessionTranscriptPath,
  findRewindCutIndex,
  hasConversationEntry,
  classifyEditRewind,
  buildRewindUnavailableNotice,
  buildRewindUsageNotice,
  buildRewindDoneNotice,
  buildRewindNothingNotice,
  buildRewindNoTurnNotice,
  parseRewindCommand,
  createTelegramClient,
  buildMessageLogLine,
  setReplyTextLookup,
  fetchWithTimeout,
  FetchTimeoutError,
  validateBridgeConfig,
  resolveBotSlug,
  resolveBotStateFile,
  appendCapped,
  atomicWriteFileSync,
  deriveLegacyAuthMode,
  MAX_TIMEOUT_MS,
} from './lib.mjs'
import { sweepOldFiles } from './retention.mjs'
import {
  DEFAULT_MAX_CONCURRENT_JOBS,
  DEFAULT_JOB_TIMEOUT_MINUTES,
  DEFAULT_JOB_NOTIFY_THREAD_RECENCY_MS,
  JOB_HEARTBEAT_STALE_MS,
  isRecentTimestamp,
  resolveJobsDir,
  buildJobSpecPath,
  buildJobLogPath,
  isJobActive,
  countActiveJobs,
  validateJobSpec,
  createJobRecord,
  markJobRunning,
  markJobFinished,
  reconcileJobsOnBoot,
  computeHeartbeatState,
  shouldRunStaleDiagnosis,
  buildStaleDiagnosisPrompt,
  parseStaleDiagnosisResponse,
  buildStaleJobAlertMessage,
  renderJobsStatusMessage,
  selectStatusRenderJobs,
  groupJobsByThread,
  buildJobCompletionCheckin,
} from './jobs.mjs'
import { loadGlobalAuthMode, saveGlobalAuthMode, seedGlobalAuthModeIfMissing, collectLegacyAuthModeValues } from './auth-mode.mjs'
import { loadGlobalFishVoice, saveGlobalFishVoice } from './fish-voice.mjs'
import { markdownToTelegramHtmlChunks, htmlToPlainFallback, renderRichTranscript, withTranscriptHeader } from './markdown-html.mjs'
import {
  DEFAULT_WORKING_STATUS,
  createLineSplitter,
  parseJsonlLine,
  isResultEvent,
  lingerTimerAction,
  extractSessionId,
  createProgressTracker,
  createStatusUpdater,
  createChatRateGate,
  extractNewSubagentBlocks,
  extractFinishedSubagentIds,
} from './stream-progress.mjs'


// The launchd plist no longer carries the key; read it from the macOS Keychain so child `claude` runs inherit it.
{
  const apiKey = resolveAnthropicApiKey(process.env)
  if (apiKey) process.env.ANTHROPIC_API_KEY = apiKey
}

const configPath = process.argv[2]
if (!configPath) {
  console.error('usage: node bridge.mjs <config.json>')
  process.exit(1)
}

const config = JSON.parse(readFileSync(configPath, 'utf8'))
const configDir = path.dirname(path.resolve(configPath))
// Only scans configDir, matching how every bot in this repo is actually launched (all *.config.json colocated at the repo root).
const siblingStateFilePaths = readdirSync(configDir)
  .filter(f => f.endsWith('.config.json') && path.resolve(configDir, f) !== path.resolve(configPath))
  .flatMap(f => {
    try {
      const siblingStateFile = JSON.parse(readFileSync(path.join(configDir, f), 'utf8')).stateFile
      return typeof siblingStateFile === 'string' || siblingStateFile == null ? [resolveBotStateFile(configDir, siblingStateFile)] : []
    } catch {
      return []
    }
  })
const stateFilePath =
  config.stateFile == null || typeof config.stateFile === 'string' ? resolveBotStateFile(configDir, config.stateFile) : null
const configError = validateBridgeConfig(config, { stateFilePath, existingStateFilePaths: siblingStateFilePaths })
if (configError) {
  console.error(`invalid config ${configPath}: ${configError}`)
  process.exit(1)
}

const { botToken, cwd, allowedUserIds, appendSystemPrompt, claudeArgs, costWarnUsd, groups, buttonsModule } = config
const groupsConfig = groups ?? {}
const stateFile = stateFilePath
const stateDir = path.dirname(stateFile)
const botSlug = resolveBotSlug(configDir, config.stateFile)
// Namespaced by botSlug: every *.config.json in this repo resolves stateDir to the same directory.
const inboxDir = path.join(stateDir, 'inbox', botSlug)
const tmpDir = path.join(stateDir, 'tmp', botSlug)
const outboxDir = path.join(stateDir, 'outbox', botSlug)
const rewindBackupDir = path.join(stateDir, 'rewind-backups', botSlug)
const jobsDir = resolveJobsDir(stateDir, botSlug)
// Created eagerly, unlike inbox/tmp/outbox above: the job sweep needs it from the very first tick.
mkdirSync(jobsDir, { recursive: true })
// Deliberately NOT namespaced by botSlug: switching auth mode anywhere should apply to every bot sharing this stateDir.
const authModeFile = path.join(stateDir, 'auth-mode.txt')
// Same cross-bot-global scope as authModeFile: picking a Fish Audio voice anywhere applies everywhere.
const fishVoiceFile = path.join(stateDir, 'fish-voice.json')
// Resolved against the bridge module's own directory, not cwd/configPath, so every config shares one file.
// Undocumented as a normal setting: lets the test suite point a scratch bridge at a fake Telegram server.
const TELEGRAM_API_ROOT = config.apiBaseUrl || 'https://api.telegram.org'
const API = `${TELEGRAM_API_ROOT}/bot${botToken}`
const GET_UPDATES_POLL_TIMEOUT_S = 30
const GET_UPDATES_FETCH_TIMEOUT_MS = 50000
const FILE_TRANSFER_TIMEOUT_MS = 60000
// Uploading several full-size photos in one sendMediaGroup call can genuinely take
// longer than a single-file send (Telegram processes/previews every item in the
// album) — a per-file budget on top of the base timeout avoids a false-timeout
// mid-upload, which used to cause a duplicate send (see sendAttachmentGroup).
const MEDIA_GROUP_PER_FILE_TIMEOUT_MS = 15000
const TTS_REQUEST_TIMEOUT_MS = 30000
// Short by design: a preprocessing nicety, not a conversation turn — must never delay a voice reply.
const PROSODY_ANNOTATION_TIMEOUT_MS = 6000
// Fire-and-forget background nicety, never awaited by the turn that triggers it — a slow/hung call just skips the rename.
const TOPIC_TITLE_TIMEOUT_MS = 15000
// Cheap model call turning raw stale-heartbeat signal into one short status phrase — bounded so a slow/hung call can never delay the shared job sweep loop (it always runs detached from sweepJobs, never awaited by it).
const JOB_STALE_DIAGNOSIS_MODEL_TIMEOUT_MS = 20000
// git/gh calls gathering signal for the check above; short since a missing repo or unauthenticated gh should resolve to "no signal" quickly, not hang.
const JOB_STALE_DIAGNOSIS_SUBPROCESS_TIMEOUT_MS = 5000
const JOB_STALE_DIAGNOSIS_LOG_TAIL_BYTES = 4000
// Telegram rate-limits editMessageText to roughly 1/sec per chat; this stays safely under
// that while still feeling "live" for the growing-text placeholder preview.
const STREAM_EDIT_INTERVAL_MS = 1300
// Idle timeout (no stdout output at all for this long), not a cap on total turn duration — a long but actively streaming turn never trips it.
const CLAUDE_TURN_TIMEOUT_MS = config.claudeTurnTimeoutMs ?? 20 * 60 * 1000
// Backstop for a runaway loop the idle timeout alone wouldn't catch; scales with it (default 20min idle -> 4h), clamped to MAX_TIMEOUT_MS so a very large claudeTurnTimeoutMs can't overflow setTimeout's range and fire almost instantly.
const CLAUDE_TURN_ABSOLUTE_TIMEOUT_MS = config.claudeTurnAbsoluteTimeoutMs ?? Math.min(CLAUDE_TURN_TIMEOUT_MS * 12, MAX_TIMEOUT_MS)
const SUBPROCESS_TIMEOUT_MS = config.subprocessTimeoutMs ?? 5 * 60 * 1000
const RETENTION_SWEEP_MAX_AGE_MS = (config.retentionDays ?? 14) * 24 * 60 * 60 * 1000
const RETENTION_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000
const JOB_SWEEP_INTERVAL_MS = config.jobSweepIntervalMs ?? 15 * 1000
const JOB_MAX_CONCURRENT_PER_BOT = config.maxConcurrentJobs ?? DEFAULT_MAX_CONCURRENT_JOBS
const JOB_DEFAULT_TIMEOUT_MINUTES = config.jobDefaultTimeoutMinutes ?? DEFAULT_JOB_TIMEOUT_MINUTES
// Floored to the turn's own max lifetime (disabled via 0 means "no cap", so floor to the largest delay Node allows instead), plus two sweep intervals of slack so the sweep that finally reads the spec isn't racing the same instant the turn's own timeout would have fired.
const JOB_NOTIFY_THREAD_RECENCY_FLOOR_MS = (CLAUDE_TURN_ABSOLUTE_TIMEOUT_MS > 0 ? CLAUDE_TURN_ABSOLUTE_TIMEOUT_MS : MAX_TIMEOUT_MS) + JOB_SWEEP_INTERVAL_MS * 2
const JOB_NOTIFY_THREAD_RECENCY_MS = Math.max(config.jobNotifyThreadRecencyMs ?? DEFAULT_JOB_NOTIFY_THREAD_RECENCY_MS, JOB_NOTIFY_THREAD_RECENCY_FLOOR_MS)
if (config.jobNotifyThreadRecencyMs != null && config.jobNotifyThreadRecencyMs < JOB_NOTIFY_THREAD_RECENCY_MS) {
  log('jobNotifyThreadRecencyMs raised from', config.jobNotifyThreadRecencyMs, 'to', JOB_NOTIFY_THREAD_RECENCY_MS, 'to cover claudeTurnAbsoluteTimeoutMs')
}

const voiceTranscriptionConfig = {
  whisperBin: DEFAULT_WHISPER_BIN,
  modelPath: DEFAULT_WHISPER_MODEL_PATH,
  language: DEFAULT_WHISPER_LANGUAGE,
  ...config.voiceTranscription,
}

const voiceReplyConfig = resolveVoiceReplyConfig(config.voiceReply)

function log(...args) {
  console.log(new Date().toISOString(), ...args)
}

function emptyState() {
  return {
    offset: 0,
    sessions: {},
    pendingRisky: {},
    voiceReply: {},
    pendingCheckins: {},
    turns: {},
    workingPhraseQueue: null,
    pendingContinue: {},
    modelConfig: {},
    jobs: {},
    jobStatusMessages: {},
    threadActivity: {},
    configPinMessages: {},
    topicTitles: {},
  }
}

function loadState() {
  if (!existsSync(stateFile)) return emptyState()
  try {
    const state = JSON.parse(readFileSync(stateFile, 'utf8'))
    state.pendingRisky ??= {}
    state.voiceReply ??= {}
    state.pendingCheckins ??= {}
    state.turns ??= {}
    state.workingPhraseQueue ??= null
    state.pendingContinue ??= {}
    state.modelConfig ??= {}
    state.jobs ??= {}
    state.jobStatusMessages ??= {}
    state.threadActivity ??= {}
    state.configPinMessages ??= {}
    state.topicTitles ??= {}
    return state
  } catch {
    return emptyState()
  }
}

// Read fresh (not cached in `state`) so a switch made anywhere takes effect here on the very next turn.
function currentAuthMode() {
  return loadGlobalAuthMode(authModeFile)
}

function currentFishVoice() {
  return loadGlobalFishVoice(fishVoiceFile)
}

function currentModelConfig(key) {
  return getModelConfig(state.modelConfig, key)
}

function saveState(state) {
  atomicWriteFileSync(stateFile, JSON.stringify(state, null, 2))
}

// threadKey -> last text+keyboard rendered onto that thread's pinned config message, purely to skip a no-op editMessageText call.
const lastConfigPinRenderKey = new Map()
// Own queue, not chatQueue: chatQueue is already holding the in-flight handleMessage/handleConfigCallbackQuery task that triggers a sync, so reusing it here would enqueue a key behind itself and deadlock (mirrors jobStatusQueue's separation from chatQueue).
const configPinQueue = createKeyedQueue()

function forgetConfigPin(key) {
  delete state.configPinMessages[key]
  lastConfigPinRenderKey.delete(key)
  saveState(state)
}

async function syncConfigPinNow(key) {
  const { chatId, threadId } = parseThreadKey(key)
  const text = buildConfigPinText(normalizeSession(state.sessions[key]))
  const fishVoiceLabel = voiceReplyConfig.provider === 'fish' ? resolveFishVoiceLabel(currentFishVoice(), voiceReplyConfig.voiceId) : null
  const keyboard = buildConfigKeyboard(chatId, currentModelConfig(key), currentAuthMode(), fishVoiceLabel)
  const renderKey = buildConfigPinRenderKey(text, keyboard)
  const entry = state.configPinMessages[key]
  let messageId = entry?.id ?? null

  if (lastConfigPinRenderKey.get(key) !== renderKey) {
    try {
      if (messageId != null) {
        await tg('editMessageText', { chat_id: chatId, message_id: messageId, text, reply_markup: keyboard })
      } else {
        const sent = await tg('sendMessage', { chat_id: chatId, text, reply_markup: keyboard, ...threadIdParam(threadId) })
        messageId = sent.message_id
        state.configPinMessages[key] = { id: messageId, pinned: false }
        saveState(state)
      }
      lastConfigPinRenderKey.set(key, renderKey)
    } catch (e) {
      const outcome = classifyConfigPinSyncError(e.message)
      if (outcome !== 'unmodified') {
        log('failed to update config status message', key, e.message)
        if (outcome === 'gone' && messageId != null) {
          forgetConfigPin(key)
          await tg('unpinChatMessage', { chat_id: chatId, message_id: messageId }).catch(() => {})
        }
        return
      }
      lastConfigPinRenderKey.set(key, renderKey)
    }
  }

  if (messageId != null && !state.configPinMessages[key]?.pinned) {
    try {
      await tg('pinChatMessage', { chat_id: chatId, message_id: messageId, disable_notification: true })
      state.configPinMessages[key].pinned = true
      saveState(state)
    } catch (e) {
      log('failed to pin config status message', key, e.message)
      // gone, not just unpinnable — a static pin text never reaches the editMessageText call that'd normally catch this, so this is the only place it can be
      if (classifyConfigPinSyncError(e.message) === 'gone') forgetConfigPin(key)
    }
  }
}

// Returns the promise so a callback handler can await its own tap's ✅ landing; other callers just don't await it.
function syncConfigPin(key) {
  return configPinQueue.enqueue(key, () => syncConfigPinNow(key)).catch(e => log('config pin sync failed', key, e.message))
}

function syncAllConfigPins() {
  for (const key of Object.keys(state.configPinMessages)) syncConfigPin(key)
}

// Every other thread's pin refreshes fire-and-forget, but the tapping chat's own pin is awaited so its ✅/row lands before the toast does.
function syncOwnPinThenBroadcastRest(key) {
  for (const otherKey of Object.keys(state.configPinMessages)) {
    if (otherKey !== key) syncConfigPin(otherKey)
  }
  return syncConfigPin(key)
}

function isConfigPinMessage(key, messageId) {
  return state.configPinMessages[key]?.id === messageId
}

const state = loadState()
// one-time: costs stored before 2026-12-29 summed running totals and are inflated 20-45x; restart from 0 so /status and the warning threshold are true again
if (!state.costFixV1) {
  for (const k of Object.keys(state.sessions ?? {})) {
    const sess = normalizeSession(state.sessions[k])
    if (sess) state.sessions[k] = { ...sess, costUsd: 0 }
  }
  state.costFixV1 = true
  saveState(state)
}
const chatQueue = createKeyedQueue()
// thread key -> single in-flight run { cancel(), promptText, placeholderId, pending, finished, pushKeyboard() }; chatQueue guarantees only one at a time.
const activeRuns = new Map()
// thread key -> Set<messageId> already folded into a join tap, so runQueuedMessage below no-ops their own already-queued run.
const consumedByJoin = new Map()
// serializes the join-count editMessageReplyMarkup calls per chat so back-to-back joins can't land out of order at Telegram
const joinKeyboardQueue = createKeyedQueue()
// `${chatId}:${messageId}` currently generating a voice note, so a duplicate/retried callback_query for the same tap is a no-op instead of a second TTS call
const listenInFlight = new Set()
const backInFlight = new Set()

function buildRunKeyboard(chatId, run) {
  return buildCancelKeyboard(chatId, run.pending.length, { back: run.backOrigin != null && !run.finished })
}

async function moveOriginToThread(chatId, origin, targetThreadId) {
  const params = { chat_id: chatId, from_chat_id: chatId, message_id: origin.message_id, ...threadIdParam(targetThreadId) }
  try {
    const forwarded = await tg('forwardMessage', params)
    return forwarded.message_id
  } catch (e) {
    log('forwardMessage failed, falling back to a marked copy', e.message)
  }
  if (typeof origin.text === 'string') {
    const sent = await tg('sendMessage', { chat_id: chatId, text: buildMovedFallbackHtml(origin), parse_mode: 'HTML', ...threadIdParam(targetThreadId) })
    return sent.message_id
  }
  const copied = await tg('copyMessage', params)
  await tg('sendMessage', {
    chat_id: chatId,
    text: '↩️ Перенесено из другой темы',
    reply_parameters: { message_id: copied.message_id, allow_sending_without_reply: true },
    ...threadIdParam(targetThreadId),
  }).catch(() => {})
  return copied.message_id
}
// setTimeout handles can't be persisted, so state.pendingCheckins is re-armed into this Map on every boot.
const checkinTimers = new Map()
for (const key of Object.keys(state.pendingCheckins)) armCheckinTimer(key)

const messageLogFile = path.join(stateDir, 'messages', `${botSlug}.jsonl`)
function logMessage(dir, msg) {
  const line = buildMessageLogLine(dir, msg)
  if (!line) return
  try {
    mkdirSync(path.dirname(messageLogFile), { recursive: true })
    appendFileSync(messageLogFile, line)
  } catch {
    // best effort
  }
}
const tg = createTelegramClient(API, {
  onResult: (method, params, result) => {
    if (method === 'sendMessage' || method === 'editMessageText') logMessage('out', result)
    else if (method === 'sendRichMessage' && result?.message_id) {
      logMessage('out', { ...result, chat: result.chat ?? { id: params?.chat_id }, text: result.text ?? params?.rich_message?.markdown })
    }
  },
})
setReplyTextLookup(id => {
  let found = null
  for (const line of readFileSync(messageLogFile, 'utf8').split('\n')) {
    if (!line.includes(`"id":${id},`)) continue
    try {
      const e = JSON.parse(line)
      if (e.id === id) found = e.text
    } catch {}
  }
  return found
})
const loadButtonsModule = createButtonsModuleLoader(resolveButtonsModulePath(buttonsModule, cwd))

// Returns the ids of the messages it created (empty for an edit of an existing one) so a
// caller can remember them and delete them later on a rewind.
async function sendReply(chatId, text, replyToMessageId, editMessageId, threadId, keyboard) {
  const content = text || '⚠️ empty response'
  const { method: richMethod, params: richParams } = buildRichReplyCall(chatId, content, replyToMessageId, editMessageId, threadId, keyboard)
  try {
    const sent = await tg(richMethod, richParams)
    return richMethod === 'sendRichMessage' && sent?.message_id != null ? [sent.message_id] : []
  } catch (e) {
    log(`${richMethod} failed, falling back to classic sendMessage/editMessageText`, e.message)
  }

  const chunks = markdownToTelegramHtmlChunks(content)
  const sentIds = []
  for (const { method, params } of buildReplyCallsFromChunks(chatId, chunks, replyToMessageId, 'HTML', editMessageId, threadId, keyboard)) {
    let sent = null
    try {
      sent = await tg(method, params)
    } catch (e) {
      log(`${method} failed, retrying as plain text`, e.message)
      const { parse_mode, ...plainParams } = params
      sent = await tg(method, { ...plainParams, text: htmlToPlainFallback(params.text) })
    }
    if (method === 'sendMessage' && sent?.message_id != null) sentIds.push(sent.message_id)
  }
  return sentIds
}

// Used when there's no placeholder to freeze into a quote (it never got sent, or freezing it
// failed) — the transcript still has to reach the chat somehow.
async function sendTranscriptQuote(chatId, quoteHtml, replyToMessageId, threadId, keyboard = null) {
  const params = {
    ...(keyboard ? { reply_markup: keyboard } : {}),
    chat_id: chatId,
    text: quoteHtml,
    parse_mode: 'HTML',
    reply_parameters: { message_id: replyToMessageId, allow_sending_without_reply: true },
    ...threadIdParam(threadId),
  }
  try {
    const sent = await tg('sendMessage', params)
    return sent.message_id
  } catch (e) {
    log('failed to send transcript quote as HTML, retrying as plain text', e.message)
    const { parse_mode, ...plainParams } = params
    try {
      const sent = await tg('sendMessage', { ...plainParams, text: htmlToPlainFallback(quoteHtml) })
      return sent.message_id
    } catch (e2) {
      log('plain-text retry also failed to send transcript quote', e2.message)
      return null
    }
  }
}

async function setReaction(chatId, messageId, emoji) {
  try {
    await tg('setMessageReaction', buildSetMessageReactionParams(chatId, messageId, emoji))
  } catch (e) {
    log('setMessageReaction failed', emoji, e.message)
  }
}

function appendThreadId(form, threadId) {
  if (threadId != null) form.append('message_thread_id', threadId)
}

async function sendAttachment(chatId, filePath, replyToMessageId, threadId) {
  const guard = assertSendablePath(filePath, stateDir)
  if (!guard.ok) {
    log('refusing to send attachment', filePath, guard.error)
    return sendReply(chatId, `⚠️ ${guard.error}`, replyToMessageId, null, threadId).catch(() => [])
  }
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    return sendReply(chatId, `⚠️ attachment not found: ${filePath}`, replyToMessageId, null, threadId).catch(() => [])
  }
  const method = pickOutboundSendMethod(filePath)
  const field = method === 'sendPhoto' ? 'photo' : 'document'
  const form = new FormData()
  form.append('chat_id', chatId)
  form.append(field, new Blob([readFileSync(filePath)]), path.basename(filePath))
  if (replyToMessageId != null) {
    form.append('reply_parameters', JSON.stringify({ message_id: replyToMessageId, allow_sending_without_reply: true }))
  }
  appendThreadId(form, threadId)
  try {
    const res = await fetchWithTimeout(fetch, `${API}/${method}`, { method: 'POST', body: form }, FILE_TRANSFER_TIMEOUT_MS)
    const data = await res.json()
    if (!data.ok) throw new Error(data.description)
    return data.result?.message_id != null ? [data.result.message_id] : []
  } catch (e) {
    log('sendAttachment failed', filePath, e.message)
    return sendReply(chatId, `⚠️ failed to send attachment ${path.basename(filePath)}: ${e.message}`, replyToMessageId, null, threadId).catch(() => [])
  }
}

// Telegram albums (sendMediaGroup) only accept 2-10 items and only photo/video mixed
// together — never mixed with documents — so this is only ever called with a
// pre-partitioned, pre-chunked list of 2-10 photo paths from sendAttachments below.
async function sendAttachmentGroup(chatId, filePaths, replyToMessageId, threadId) {
  const { fields, media } = buildMediaGroupPayload(filePaths)
  const form = new FormData()
  form.append('chat_id', chatId)
  form.append('media', JSON.stringify(media))
  for (const { field, filePath } of fields) {
    form.append(field, new Blob([readFileSync(filePath)]), path.basename(filePath))
  }
  if (replyToMessageId != null) {
    form.append('reply_parameters', JSON.stringify({ message_id: replyToMessageId, allow_sending_without_reply: true }))
  }
  appendThreadId(form, threadId)
  const timeoutMs = Math.max(FILE_TRANSFER_TIMEOUT_MS, filePaths.length * MEDIA_GROUP_PER_FILE_TIMEOUT_MS)
  try {
    const res = await fetchWithTimeout(fetch, `${API}/sendMediaGroup`, { method: 'POST', body: form }, timeoutMs)
    const data = await res.json()
    if (!data.ok) throw new Error(data.description)
    return (data.result || []).map((m) => m.message_id).filter((id) => id != null)
  } catch (e) {
    if (e instanceof FetchTimeoutError) {
      // Our client gave up waiting, but Telegram may well have already received and
      // sent the album — retrying by resending every file individually risks (and,
      // before this fix, caused in practice) a duplicate album + separate messages.
      // Report the ambiguous outcome instead of guessing.
      log('sendAttachmentGroup timed out, not retrying individually', filePaths.join(', '), e.message)
      return sendReply(
        chatId,
        `⚠️ sending ${filePaths.length} photos as an album timed out after ${timeoutMs}ms — it may have gone through anyway, check the chat before resending.`,
        replyToMessageId,
        null,
        threadId
      ).catch(() => [])
    }
    log('sendAttachmentGroup failed, falling back to individual sends', filePaths.join(', '), e.message)
    const ids = []
    for (const filePath of filePaths) {
      ids.push(...(await sendAttachment(chatId, filePath, replyToMessageId, threadId)))
    }
    return ids
  }
}

// Entry point for a batch of ATTACH paths from one reply: 2+ photos go out as a single
// Telegram album instead of one message per photo, everything else (single photo,
// documents) goes through the existing one-file-per-message sendAttachment.
async function sendAttachments(chatId, filePaths, replyToMessageId, threadId) {
  const ids = []
  const validPaths = []
  for (const filePath of filePaths) {
    const guard = assertSendablePath(filePath, stateDir)
    if (!guard.ok) {
      log('refusing to send attachment', filePath, guard.error)
      ids.push(...(await sendReply(chatId, `⚠️ ${guard.error}`, replyToMessageId, null, threadId).catch(() => [])))
      continue
    }
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      ids.push(...(await sendReply(chatId, `⚠️ attachment not found: ${filePath}`, replyToMessageId, null, threadId).catch(() => [])))
      continue
    }
    validPaths.push(filePath)
  }

  const { photoPaths, otherPaths } = partitionAttachmentPaths(validPaths)
  for (const chunk of chunkPaths(photoPaths)) {
    if (chunk.length >= 2) {
      ids.push(...(await sendAttachmentGroup(chatId, chunk, replyToMessageId, threadId)))
    } else if (chunk.length === 1) {
      ids.push(...(await sendAttachment(chatId, chunk[0], replyToMessageId, threadId)))
    }
  }
  for (const filePath of otherPaths) {
    ids.push(...(await sendAttachment(chatId, filePath, replyToMessageId, threadId)))
  }
  return ids
}

const CANCEL_SIGKILL_GRACE_MS = 3000
// how long claude may keep running after its result event before the bridge stops it (see lingerTimerAction)
const RESULT_EXIT_GRACE_MS = config.resultExitGraceMs ?? 10 * 1000

// Returns { promise, cancel } instead of a plain Promise so a caller can kill the run
// early (e.g. a Telegram "Cancel" button) without waiting for it to finish on its own.
function runClaude(prompt, sessionId, onEvent, authMode, modelConfig, notifyThreadKey) {
  // Saved immediately, not deferred to a later completion-path saveState: a restart between this stamp and that later save would otherwise make isThreadRecentlyActive wrongly reject this very turn's own still-fresh job spec.
  if (notifyThreadKey) {
    state.threadActivity[notifyThreadKey] = Date.now()
    saveState(state)
  }
  const args = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--include-partial-messages',
    '--verbose',
    '--permission-mode',
    'bypassPermissions',
  ]
  if (sessionId) args.push('--resume', sessionId)
  args.push(
    '--append-system-prompt',
    combineSystemPrompts(
      buildOutboundAttachmentInstructions(),
      buildReactionMarkerInstructions(),
      buildCheckinMarkerInstructions(),
      buildNoReplyMarkerInstructions(),
      buildJobMarkerInstructions(jobsDir, notifyThreadKey),
      appendSystemPrompt
    )
  )
  if (Array.isArray(claudeArgs)) args.push(...claudeArgs)
  // pushed last so a chat's own /config choice always wins over a --model/--effort baked into claudeArgs (claude CLI takes the last occurrence of a repeated flag)
  args.push(...buildModelConfigArgs(modelConfig))

  // detached so `child.pid` is its own process-group leader: killing -child.pid kills
  // the whole tree (claude itself plus any Bash-spawned OS subprocesses), not just claude
  // compact earlier than the org default (~350k): reading context past 200k is the expensive part. An already-set env var wins.
  const childEnv = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000', ...buildChildEnv(process.env, authMode) }
  const child = spawn('claude', args, { cwd, env: childEnv, detached: true })
  const pushChunk = createLineSplitter()
  let result = null
  let capturedSessionId = null
  let err = ''
  let stdoutTail = ''

  let sigkillTimer = null
  let timedOut = false
  let timedOutReason = null // 'idle' | 'absolute' — first one to fire wins, kept distinct so a future log/metric can tell a hang apart from a runaway loop
  let turnTimeoutTimer = null
  let lingerTimer = null
  let lingerKilled = false
  function clearLingerTimer() {
    if (lingerTimer) clearTimeout(lingerTimer)
    lingerTimer = null
  }
  // only claude's own pid gets SIGTERM, so a detached tool (Chrome on a CDP port) can outlive the turn;
  // the group SIGKILL is the fallback if claude ignores it
  function stopLingeringClaude() {
    lingerTimer = null
    if (child.exitCode != null || child.signalCode != null) return
    log(`claude still running ${RESULT_EXIT_GRACE_MS}ms after its result (background task?), stopping it`)
    lingerKilled = true
    try {
      process.kill(child.pid, 'SIGTERM')
    } catch (e) {
      log('linger: SIGTERM failed', e.message)
    }
    if (!sigkillTimer) {
      sigkillTimer = setTimeout(() => {
        if (child.exitCode == null && child.signalCode == null) {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch (e) {
            log('linger: SIGKILL failed', e.message)
          }
        }
      }, CANCEL_SIGKILL_GRACE_MS)
    }
  }
  function markTimedOut(reason) {
    if (timedOut) return // already timed out via the other timer — don't overwrite which one actually caught it
    timedOut = true
    timedOutReason = reason
    cancel()
  }
  // Idle timeout (rearmed below on every stdout chunk) so a busy-but-progressing turn is never killed.
  function armTurnTimeout() {
    if (!CLAUDE_TURN_TIMEOUT_MS) return
    if (turnTimeoutTimer) clearTimeout(turnTimeoutTimer)
    turnTimeoutTimer = setTimeout(() => markTimedOut('idle'), CLAUDE_TURN_TIMEOUT_MS)
  }
  armTurnTimeout()
  // Absolute backstop, never rearmed: catches a runaway loop that keeps emitting small chunks forever (idle timeout alone wouldn't).
  const absoluteTimeoutTimer = CLAUDE_TURN_ABSOLUTE_TIMEOUT_MS
    ? setTimeout(() => markTimedOut('absolute'), CLAUDE_TURN_ABSOLUTE_TIMEOUT_MS)
    : null

  child.stdout.on('data', d => {
    armTurnTimeout()
    const text = d.toString()
    stdoutTail = appendCapped(stdoutTail, text, 2000)
    for (const line of pushChunk(text)) {
      const event = parseJsonlLine(line)
      if (!event) continue
      // captured from the first event, not just `result`, so a hard kill still leaves a resumable id
      if (capturedSessionId == null) {
        capturedSessionId = extractSessionId(event)
        if (capturedSessionId != null) persistCapturedSessionId(notifyThreadKey, capturedSessionId)
      }
      if (isResultEvent(event)) result = event
      const lingerAction = lingerTimerAction(event)
      if (lingerAction === 'disarm') clearLingerTimer()
      if (lingerAction === 'arm' && RESULT_EXIT_GRACE_MS) {
        clearLingerTimer()
        lingerTimer = setTimeout(stopLingeringClaude, RESULT_EXIT_GRACE_MS)
      }
      if (onEvent) {
        // onEvent may be async (it can send/delete subagent placeholder messages);
        // fire-and-forget it here, same as before, but catch both sync throws and
        // async rejections so a failure never crashes the stdout handler
        Promise.resolve()
          .then(() => onEvent(event))
          .catch(e => log('progress onEvent handler failed', e.message))
      }
    }
  })
  child.stderr.on('data', d => (err = appendCapped(err, d, 2000)))

  const promise = new Promise((resolve, reject) => {
    // a grandchild that inherited claude's stdout can keep 'close' from ever firing, so a linger stop settles on 'exit'
    child.on('exit', () => {
      clearLingerTimer()
      if (lingerKilled && result) {
        if (sigkillTimer) clearTimeout(sigkillTimer)
        if (turnTimeoutTimer) clearTimeout(turnTimeoutTimer)
        if (absoluteTimeoutTimer) clearTimeout(absoluteTimeoutTimer)
        resolve(result)
      }
    })
    child.on('error', e => {
      clearLingerTimer()
      if (turnTimeoutTimer) clearTimeout(turnTimeoutTimer)
      if (absoluteTimeoutTimer) clearTimeout(absoluteTimeoutTimer)
      reject(e)
    })
    child.on('close', code => {
      clearLingerTimer()
      if (sigkillTimer) clearTimeout(sigkillTimer)
      if (turnTimeoutTimer) clearTimeout(turnTimeoutTimer)
      if (absoluteTimeoutTimer) clearTimeout(absoluteTimeoutTimer)
      // a result that arrived just as the timeout killed the process is still a real result, same as for a manual cancel.
      if (result) return resolve(result)
      if (timedOut) {
        const detail =
          timedOutReason === 'idle'
            ? `no output for ${CLAUDE_TURN_TIMEOUT_MS}ms`
            : `still running after ${CLAUDE_TURN_ABSOLUTE_TIMEOUT_MS}ms`
        return reject(Object.assign(new Error(`claude turn timed out (${timedOutReason}: ${detail})`), { timedOut: true, timedOutReason }))
      }
      reject(new Error(err || `claude exited ${code} with no result event\n${stdoutTail}`))
    })
  })

  function cancel() {
    if (child.exitCode != null || child.signalCode != null) return
    if (sigkillTimer) return // already cancelling (e.g. a manual Cancel racing the turn timeout) — don't orphan the first SIGKILL timer
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch (e) {
      log('cancel: SIGTERM failed', e.message)
    }
    sigkillTimer = setTimeout(() => {
      if (child.exitCode == null && child.signalCode == null) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch (e) {
          log('cancel: SIGKILL failed', e.message)
        }
      }
    }, CANCEL_SIGKILL_GRACE_MS)
  }

  return { promise, cancel, getSessionId: () => capturedSessionId }
}

const claudeConfigDir = expandHome(process.env.CLAUDE_CONFIG_DIR || '~/.claude', homedir())

// the OAuth login lives in ~/.claude.json, unaffected by a CLAUDE_CONFIG_DIR override
function hasOAuthLogin() {
  try {
    const data = JSON.parse(readFileSync(path.join(homedir(), '.claude.json'), 'utf8'))
    return Boolean(data?.oauthAccount)
  } catch (e) {
    log('hasOAuthLogin: could not read/parse ~/.claude.json', e.message)
    return false
  }
}

// Only checks the switching bot's own process env, even though the switch itself is global — accepted because every bot reads the same Keychain item at startup, so they can't actually diverge in this deployment.
const AUTH_MODE_PREREQUISITES = {
  subscription: () =>
    hasOAuthLogin() ? null : '⚠️ no Claude subscription (OAuth) login found on this machine — run `claude login` first, then try again.',
  apikey: () => (process.env.ANTHROPIC_API_KEY ? null : '⚠️ ANTHROPIC_API_KEY is not set in this process — nothing to switch to.'),
}

// claude derives the project dir name from the *resolved* cwd (/tmp -> /private/tmp on macOS)
const resolvedCwd = (() => {
  try {
    return realpathSync(cwd)
  } catch {
    return cwd
  }
})()

function resolveTranscriptPath(sessionId) {
  for (const dir of [resolvedCwd, cwd]) {
    const candidate = buildSessionTranscriptPath(claudeConfigDir, dir, sessionId)
    if (existsSync(candidate)) return candidate
  }
  try {
    for (const projectDir of readdirSync(path.join(claudeConfigDir, 'projects'))) {
      const candidate = path.join(claudeConfigDir, 'projects', projectDir, `${sessionId}.jsonl`)
      if (existsSync(candidate)) return candidate
    }
  } catch (e) {
    log('failed to scan claude project dirs', e.message)
  }
  return null
}

// Claude Code resumes a session from the last entry of its transcript, so dropping every
// line from a given turn onwards is what makes `--resume` come back with the context as it
// was *before* that turn — i.e. the CLI's own rewind, done from the outside.
function rewindTranscript(sessionId, anchorMessageId) {
  const file = resolveTranscriptPath(sessionId)
  if (!file) return { ok: false, error: `no transcript file for session ${sessionId}` }
  const lines = readFileSync(file, 'utf8').split('\n').filter(line => line.trim())
  const cutIndex = findRewindCutIndex(lines, anchorMessageId)
  if (cutIndex < 0) return { ok: false, error: `message ${anchorMessageId} not found in ${path.basename(file)}` }
  const kept = lines.slice(0, cutIndex)
  try {
    mkdirSync(rewindBackupDir, { recursive: true })
    copyFileSync(file, path.join(rewindBackupDir, `${sessionId}.jsonl`))
  } catch (e) {
    log('rewind backup failed, continuing anyway', e.message)
  }
  atomicWriteFileSync(file, kept.length ? `${kept.join('\n')}\n` : '')
  return { ok: true, removed: lines.length - kept.length, sessionUsable: hasConversationEntry(kept) }
}

// clears a stale Continue button/state left over from a turn a newer message/reset/rewind has since superseded
async function clearPendingContinue(chatId, key) {
  const pending = state.pendingContinue[key]
  if (!pending) return
  delete state.pendingContinue[key]
  if (pending.placeholderId != null) {
    // an abandoned Continue offer needs a terminal marker, not just a stripped keyboard, or the last progress line looks like a stuck bot
    const lines = (pending.checkpointHistory ?? []).map(entry => entry?.line ?? entry)
    const text = [...lines, '🚫 cancelled'].join('\n')
    await tg('editMessageText', buildPlaceholderEditParams(chatId, pending.placeholderId, text, false, { inline_keyboard: [] })).catch(() => {})
  }
}

// anchorBotMessageId pins the append to the turn owning that bot message, instead of always the latest turn (which may since belong to an unrelated later message)
function trackBotMessages(key, ids, anchorBotMessageId) {
  const turnList = state.turns[String(key)]
  if (!turnList?.length || !ids?.length) return
  const turnIndex = anchorBotMessageId != null ? findTurnIndexByBotMessageId(turnList, anchorBotMessageId) : turnList.length - 1
  if (turnIndex < 0) return
  const turn = turnList[turnIndex]
  turn.botMessageIds = [...(turn.botMessageIds ?? []), ...ids]
  saveState(state)
}

async function deleteBotMessages(chatId, ids) {
  for (const messageId of ids) {
    await tg('deleteMessage', { chat_id: chatId, message_id: messageId }).catch(e =>
      log('failed to delete bot message on rewind', messageId, e.message)
    )
  }
}

// An edited Telegram message means "pretend everything from here on never happened":
// rewind the claude session to just before that turn, wipe the bot's own follow-up
// messages, then run the edited text as if it had just arrived.
async function handleEditedMessage(msg) {
  const chatId = String(msg.chat.id)
  const key = threadKey(chatId, msg)
  const turnList = state.turns[key] ?? []
  const turnIndex = findTurnIndexByMessageId(turnList, msg.message_id)
  const turn = turnIndex >= 0 ? turnList[turnIndex] : null
  // resolved before any side effect below, since a required @mention can land on any album member, not just the edited one
  const editedMsg = resolveEditedMessageForTurn(turn?.memberMessages, msg)
  if (!isAuthorizedMessage(editedMsg)) return
  const session = normalizeSession(state.sessions[key])
  const rewindability = classifyEditRewind(turn, session)

  const outcome = await applyTurnRewind({ chatId, key, turnList, turnIndex, turn, session, rewindability, noticeReplyTo: msg })
  if (outcome === 'failed') return
  await handleMessage(editedMsg)
}

async function applyTurnRewind({ chatId, key, turnList, turnIndex, turn, session, rewindability, noticeReplyTo }) {
  if (rewindability === 'none') {
    log('rewind skipped, nothing to rewind for', key, noticeReplyTo.message_id)
    if (turn) {
      // splice out just this one stale turn so a repeat edit doesn't keep matching the same dead record
      await deleteBotMessages(chatId, turn.botMessageIds ?? [])
      state.turns[key] = [...turnList.slice(0, turnIndex), ...turnList.slice(turnIndex + 1)]
      saveState(state)
    }
    return 'skipped'
  }
  if (rewindability === 'unavailable') {
    log('rewind unavailable', key, noticeReplyTo.message_id, 'turn=', Boolean(turn), 'session=', session?.id)
    await sendReply(chatId, buildRewindUnavailableNotice(), noticeReplyTo.message_id, null, resolveThreadId(noticeReplyTo)).catch(() => {})
    return 'failed'
  }

  const rewind = rewindTranscript(session.id, turn.anchorMessageId ?? turn.userMessageId)
  if (!rewind.ok) {
    log('rewind failed', key, rewind.error)
    await sendReply(chatId, buildRewindUnavailableNotice(), noticeReplyTo.message_id, null, resolveThreadId(noticeReplyTo)).catch(() => {})
    return 'failed'
  }
  log('rewound session', session.id, 'dropped', rewind.removed, 'transcript lines from turn', turnIndex)

  await deleteBotMessages(chatId, collectBotMessageIdsFrom(turnList, turnIndex))
  state.turns[key] = turnList.slice(0, turnIndex)
  if (!rewind.sessionUsable) {
    delete state.sessions[key]
    clearJobOnDoneCheckinsForThread(key)
  }
  delete state.pendingRisky[key]
  cancelCheckin(key)
  await clearPendingContinue(chatId, key)
  saveState(state)
  return 'rewound'
}

// the replied-to message itself is dropped, not re-run — only the optional text after the command runs in its place
async function handleRewindCommand(msg, replacementText) {
  const chatId = String(msg.chat.id)
  const key = threadKey(chatId, msg)
  const threadId = resolveThreadId(msg)
  const targetId = extractReplyToMessageId(msg)
  if (targetId == null) {
    await sendReply(chatId, buildRewindUsageNotice(), msg.message_id, null, threadId).catch(() => {})
    return
  }
  const turnList = state.turns[key] ?? []
  const turnIndex = findTurnIndexByMessageId(turnList, targetId)
  const turn = turnIndex >= 0 ? turnList[turnIndex] : null
  if (!turn) {
    await sendReply(chatId, buildRewindNoTurnNotice(), msg.message_id, null, threadId).catch(() => {})
    return
  }
  const outcome = await applyTurnRewind({
    chatId,
    key,
    turnList,
    turnIndex,
    turn,
    session: normalizeSession(state.sessions[key]),
    rewindability: classifyEditRewind(turn, normalizeSession(state.sessions[key])),
    noticeReplyTo: msg,
  })
  if (outcome === 'failed') return
  if (replacementText) {
    const { message_id, date, chat, from, message_thread_id, is_topic_message, sender_chat } = msg
    await handleMessage({ message_id, date, chat, from, message_thread_id, is_topic_message, sender_chat, text: replacementText })
    return
  }
  if (outcome === 'skipped') {
    await sendReply(chatId, buildRewindNothingNotice(), msg.message_id, null, threadId).catch(() => {})
    return
  }
  await sendReply(chatId, buildRewindDoneNotice(), msg.message_id, null, threadId).catch(() => {})
}

function clearCheckinTimer(key) {
  const handle = checkinTimers.get(key)
  if (handle) {
    clearTimeout(handle)
    checkinTimers.delete(key)
  }
}

function armCheckinTimer(key) {
  clearCheckinTimer(key)
  const pending = state.pendingCheckins[key]
  if (!pending) return
  const delayMs = Math.max(0, pending.dueAt - Date.now())
  const handle = setTimeout(() => {
    checkinTimers.delete(key)
    chatQueue.enqueue(key, () => runCheckin(key)).catch(e => log('queued runCheckin rejected', e))
  }, delayMs)
  checkinTimers.set(key, handle)
}

// Folds into an already-pending check-in for this thread (earliest dueAt wins, instructions concatenate) instead of silently clobbering it — a job finishing must never erase a model's own still-pending CHECKIN: marker, or vice versa.
function scheduleCheckin(key, sessionId, checkin, hopCount = 1) {
  state.pendingCheckins[key] = mergePendingCheckin(state.pendingCheckins[key], { sessionId, checkin, hopCount, now: Date.now() })
  saveState(state)
  armCheckinTimer(key)
}

function cancelCheckin(key) {
  clearCheckinTimer(key)
  delete state.pendingCheckins[key]
}

// The retry resumes a session that already holds the original message, so a short nudge replaces re-sending the whole prompt (which would land in the transcript twice).
const EMPTY_RETRY_NUDGE = '[bridge] Your previous reply was empty. Answer the last user message above.'

function persistCapturedSessionId(key, sessionId) {
  const merged = mergeCapturedSessionId(state.sessions[key], sessionId)
  if (!merged) return
  state.sessions[key] = merged
  saveState(state)
}

// Accumulates one attempt's cost immediately (not just the surviving attempt after a retry loop), so a discarded empty-retry attempt's real spend is never dropped from the tracked session cost.
function accumulateAttemptCost(newSession, key, result) {
  if (!result.session_id) return newSession
  const updated = accumulateSessionCost(newSession, result.session_id, result.total_cost_usd)
  state.sessions[key] = updated
  saveState(state)
  syncConfigPin(key)
  return updated
}

async function runCheckin(key) {
  const pending = state.pendingCheckins[key]
  if (!pending) return
  delete state.pendingCheckins[key]
  saveState(state)

  const { chatId, threadId } = parseThreadKey(key)
  const priorSession = normalizeSession(state.sessions[key])
  const sessionId = priorSession?.id ?? pending.sessionId
  if (!sessionId) {
    log('skipping check-in, no session to resume', key)
    return
  }

  try {
    const checkinPrompt = buildCheckinFollowupPrompt(pending.instruction)
    let result
    let markers
    let resumeSessionId = sessionId
    let newSession = priorSession
    for (let attempt = 0; ; attempt++) {
      result = await runClaude(attempt === 0 ? checkinPrompt : EMPTY_RETRY_NUDGE, resumeSessionId, undefined, currentAuthMode(), currentModelConfig(key), key).promise
      newSession = accumulateAttemptCost(newSession, key, result)
      markers = extractResponseMarkers(result.result)
      if (!shouldRetryEmptyResult(result, markers) || attempt >= MAX_EMPTY_RESULT_RETRIES) break
      log('check-in returned an empty result with no error, retrying', key, `attempt ${attempt + 1}`)
      resumeSessionId = result.session_id ?? resumeSessionId
    }
    const { text: cleanedResult, attachPaths, checkin: nextCheckin, noReply } = markers
    const costWarningCrossed = newSession && crossedCostThreshold(priorSession?.costUsd ?? 0, newSession.costUsd, costWarnUsd)
    const suppressReply = noReply && !cleanedResult && !result.is_error && !costWarningCrossed
    let replyText = result.is_error
      ? `⚠️ ${cleanedResult || 'check-in error'}`
      : cleanedResult || '⚠️ empty check-in response, even after a retry.'
    if (costWarningCrossed) {
      replyText = `${buildCostWarning(newSession.costUsd, costWarnUsd)}\n\n${replyText}`
    }
    if (!suppressReply) {
      trackBotMessages(key, await sendReply(chatId, replyText, null, null, threadId))
    }
    if (!result.is_error) {
      trackBotMessages(key, await sendAttachments(chatId, attachPaths, null, threadId))
      if (nextCheckin) {
        const hopCount = (pending.hopCount ?? 1) + 1
        if (checkinChainExceeded(hopCount)) {
          await sendReply(
            chatId,
            `⚠️ automated check-in chain hit its ${CHECKIN_MAX_CHAINED_HOPS}-hop safety cap — stopping here, please check on it yourself.`,
            null,
            null,
            threadId
          )
        } else {
          scheduleCheckin(key, newSession?.id ?? sessionId, nextCheckin, hopCount)
        }
      }
    }
  } catch (e) {
    log('runCheckin failed', key, e.message)
    const text = e.timedOut ? '⏱️ automated check-in timed out' : `⚠️ automated check-in failed: ${e.message}`
    await sendReply(chatId, text, null, null, threadId).catch(() => {})
  }
}

// jobId -> live child handle; only present for jobs this exact process instance spawned.
const jobChildren = new Map()
// threadKey -> last status text sent/edited, purely to skip a no-op editMessageText call.
const lastRenderedJobsText = new Map()
// Serializes updateJobStatusMessages' per-thread work against concurrent callers (a job's own exit event, the sweep timer, boot reconciliation).
const jobStatusQueue = createKeyedQueue()

// Object.hasOwn, not `!= null`: a plain lookup resolves an inherited name like "__proto__" to a truthy value even when unconfigured.
function isThreadKeyAuthorized(key) {
  const { chatId } = parseThreadKey(key)
  return allowedUserIds.includes(chatId) || Object.hasOwn(groupsConfig, chatId)
}

function isThreadRecentlyActive(key) {
  return isRecentTimestamp(state.threadActivity[key], Date.now(), JOB_NOTIFY_THREAD_RECENCY_MS)
}

function isPidAlive(pid) {
  if (pid == null) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM' // exists but owned by someone else — still alive
  }
}

// Mirrors runClaude's own cancel(): SIGTERM the job's whole process group, SIGKILL after a grace period if it ignored that.
function killJobProcessGroup(pid, child) {
  try {
    process.kill(-pid, 'SIGTERM')
  } catch (e) {
    log('job timeout SIGTERM failed', pid, e.message)
  }
  setTimeout(() => {
    // The child handle (when we have one) is immune to pid reuse, unlike isPidAlive's process.kill(pid, 0) probe.
    const alive = child ? child.exitCode == null && child.signalCode == null : isPidAlive(pid)
    if (alive) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch (e) {
        log('job timeout SIGKILL failed', pid, e.message)
      }
    }
  }, CANCEL_SIGKILL_GRACE_MS)
}

// Called whenever a thread's session gets invalidated (a /new, or a rewind that drops the session) so a job finishing later doesn't talk its result into whatever unrelated session occupies that thread next.
function clearJobOnDoneCheckinsForThread(key) {
  for (const record of Object.values(state.jobs)) {
    if (record.notifyThreadKey === key && record.onDoneCheckin) record.onDoneCheckin = null
  }
}

const JOB_IDLE_REPORT_MS = 55 * 60 * 1000

function buildIdleJobReport(job, logTail) {
  const outcome =
    job.status === 'done' ? `finished (exit code ${job.exitCode})`
    : job.status === 'timed-out' ? `timed out after ${job.timeoutMinutes} min`
    : job.status === 'unknown' ? 'outcome unknown (bridge restarted)'
    : `failed${job.exitCode != null ? ` (exit code ${job.exitCode})` : ''}`
  let detail = ''
  for (const line of String(logTail ?? '').split('\n').reverse()) {
    if (!line.includes('"type":"result"')) continue
    try {
      const r = JSON.parse(line)
      if (typeof r.result === 'string') detail = r.result.trim()
    } catch {}
    break
  }
  if (!detail) detail = String(logTail ?? '').trim().split('\n').slice(-8).join('\n')
  detail = detail.slice(-1500)
  return `Job "${job.description}" ${outcome}. The session was idle for over an hour, so I did not wake it.${detail ? `\n\n${detail}` : ''}\n\nLog: ${job.logPath}`
}

// Shared terminal-transition path for a job (own exit, liveness-poll miss, or boot reconciliation): persists the record, fires onDoneCheckin, refreshes the status message.
function finalizeJob(jobId, record) {
  jobChildren.delete(jobId)
  state.jobs[jobId] = record
  saveState(state)
  const idleMs = Date.now() - (state.threadActivity[record.notifyThreadKey] ?? 0)
  if (record.onDoneCheckin && !record.onDoneCheckin.instruction && record.startedAt != null && idleMs > JOB_IDLE_REPORT_MS) {
    // The prompt cache expired: resuming the session would re-write its whole context just to say "done". Post the result directly instead.
    const { chatId, threadId } = parseThreadKey(record.notifyThreadKey)
    const text = buildIdleJobReport(record, readJobLogTail(record.logPath, 6000))
    sendReply(chatId, text, null, null, threadId).catch(e => log('idle job report failed', e.message))
  } else if (record.onDoneCheckin) {
    const sessionId = normalizeSession(state.sessions[record.notifyThreadKey])?.id
    if (!sessionId) {
      log('skipping job completion check-in, no session for thread', record.notifyThreadKey)
    } else {
      // Single source of truth for the hop count: whatever's already pending for this thread, not a separate counter that could fall out of sync with it.
      const hopCount = (state.pendingCheckins[record.notifyThreadKey]?.hopCount ?? 0) + 1
      if (checkinChainExceeded(hopCount)) {
        log('job completion check-in chain hit its safety cap', record.notifyThreadKey)
      } else {
        scheduleCheckin(record.notifyThreadKey, sessionId, buildJobCompletionCheckin(record), hopCount)
      }
    }
  }
  updateJobStatusMessages().catch(e => log('updateJobStatusMessages failed', e.message))
}

function handleJobExit(jobId, { code, signal, spawnFailed = false }) {
  const record = state.jobs[jobId]
  if (!record || !isJobActive(record)) return
  const status = spawnFailed ? 'failed' : record.killedForTimeout ? 'timed-out' : code === 0 ? 'done' : 'failed'
  finalizeJob(jobId, markJobFinished(record, { status, exitCode: code, signal, now: Date.now() }))
}

function startJob(jobId, spec, specPath) {
  const now = Date.now()
  const logPath = buildJobLogPath(jobsDir, jobId)
  const record = createJobRecord({ id: jobId, spec, now, logPath, defaultTimeoutMinutes: JOB_DEFAULT_TIMEOUT_MINUTES })
  let child
  let fd
  try {
    fd = openSync(logPath, 'a')
    // detached so child.pid is its own process-group leader, immune to the claude turn's own process-group kill on cancel/timeout.
    child = spawn('/bin/sh', ['-c', spec.command], {
      cwd: spec.cwd ? expandHome(spec.cwd, homedir()) : cwd,
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000', ...process.env },
      detached: true,
      stdio: ['ignore', fd, fd],
    })
  } catch (e) {
    log('failed to start background job', jobId, e.message)
    rmSync(specPath, { force: true })
    finalizeJob(jobId, markJobFinished(record, { status: 'failed', now: Date.now() }))
    return
  } finally {
    // Closed here (not just on the success path) so a spawn() that throws after openSync succeeded doesn't leak the fd.
    if (fd != null) closeSync(fd)
  }
  // Everything below only runs once spawn has actually succeeded, so a failure here (e.g. rmSync/saveState) can never mis-report an actually-running job as failed.
  child.unref()
  const running = markJobRunning(record, child.pid, now)
  jobChildren.set(jobId, child)
  // A command that fails to spawn at all never gets an 'exit' event, only 'error' — handled the same way so it can't be reported as a false "done".
  child.on('exit', (code, signal) => handleJobExit(jobId, { code, signal }))
  child.on('error', e => {
    log('background job process error', jobId, e.message)
    handleJobExit(jobId, { code: null, signal: null, spawnFailed: true })
  })
  log('started background job', jobId, spec.description, 'pid=', child.pid)
  state.jobs[jobId] = running
  rmSync(specPath, { force: true })
  saveState(state)
}

async function notifyJobRejected(spec, error) {
  const key = typeof spec?.notifyThreadKey === 'string' && spec.notifyThreadKey.trim() ? spec.notifyThreadKey : null
  if (!key || !isThreadKeyAuthorized(key)) return
  const { chatId, threadId } = parseThreadKey(key)
  await tg('sendMessage', {
    chat_id: chatId,
    text: `⚠️ background job spec rejected: ${error}`,
    ...threadIdParam(threadId),
  }).catch(e => log('failed to notify job spec rejection', e.message))
}

const NOTIFY_THREAD_KEY_RE = /"notifyThreadKey"\s*:\s*"([^"]+)"/

// Polls jobsDir like the retention sweep polls inbox/tmp/outbox; a new spec is consumed (deleted) exactly once, accepted or rejected.
async function pickUpNewJobSpecs() {
  let files
  try {
    files = readdirSync(jobsDir)
  } catch (e) {
    log('failed to read jobs dir', jobsDir, e.message)
    return
  }
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    const jobId = path.basename(file, '.json')
    const specPath = buildJobSpecPath(jobsDir, jobId)
    let rawText
    let spec
    try {
      rawText = readFileSync(specPath, 'utf8')
      spec = JSON.parse(rawText)
    } catch (e) {
      // Could just be a partial write this same sweep tick caught mid-flight — give it one more sweep before giving up.
      let mtimeMs = 0
      try {
        mtimeMs = statSync(specPath).mtimeMs
      } catch {}
      if (Date.now() - mtimeMs < JOB_SWEEP_INTERVAL_MS * 2) continue
      log('failed to parse job spec, discarding', specPath, e.message)
      await notifyJobRejected({ notifyThreadKey: rawText?.match(NOTIFY_THREAD_KEY_RE)?.[1] }, `spec file could not be parsed as JSON: ${e.message}`)
      rmSync(specPath, { force: true })
      continue
    }
    if (Object.hasOwn(state.jobs, jobId)) {
      log('rejected job spec, job id already used', specPath)
      await notifyJobRejected(spec, `job id "${jobId}" was already used by an earlier job — pick a new, unused id`)
      rmSync(specPath, { force: true })
      continue
    }
    const validation = validateJobSpec(spec, {
      jobId,
      jobsDir,
      filePath: specPath,
      activeCount: countActiveJobs(state.jobs),
      maxConcurrentJobs: JOB_MAX_CONCURRENT_PER_BOT,
      isThreadKeyAuthorized,
      isThreadRecentlyActive,
    })
    if (!validation.ok) {
      log('rejected job spec', specPath, validation.error)
      await notifyJobRejected(spec, validation.error)
      rmSync(specPath, { force: true })
      continue
    }
    startJob(jobId, spec, specPath)
  }
}

// A job with a live child handle (spawned by this process) is checked via that handle; a restart-adopted one has its pid polled instead.
function checkRunningJobs() {
  const now = Date.now()
  for (const [jobId, record] of Object.entries(state.jobs)) {
    if (!isJobActive(record)) continue
    const child = jobChildren.get(jobId)
    const alive = child ? child.exitCode == null && child.signalCode == null : isPidAlive(record.pid)
    if (!alive) {
      // No live child handle means this is a restart-adopted job whose real exit code was never observed — "unknown", not a guessed "done", so a real failure is never silently reported as a success. A live handle that's already dead (defensive: handleJobExit's own 'exit' listener normally beats this poll to it) still has its real exit code/signal available.
      const status = record.killedForTimeout ? 'timed-out' : child ? (child.exitCode === 0 ? 'done' : 'failed') : 'unknown'
      finalizeJob(jobId, markJobFinished(record, { status, exitCode: child?.exitCode ?? null, signal: child?.signalCode ?? null, now }))
      continue
    }
    try {
      record.lastHeartbeatAt = statSync(record.logPath).mtimeMs
    } catch {
      // log file not created yet (or briefly missing) — leave the previous heartbeat timestamp
    }
    if (computeHeartbeatState(record, now) === 'stale') {
      maybeRunStaleJobDiagnosis(jobId, record, now)
    } else if (record.staleDiagnosis) {
      // heartbeat recovered — drop the stale cache so a later stale spell starts its own fresh diagnosis (and can re-notify) instead of reusing a now-irrelevant phrase.
      record.staleDiagnosis = null
    }
    if (!record.killedForTimeout && now >= record.startedAt + record.timeoutMinutes * 60_000) {
      log('background job timed out, killing its process group', jobId, record.description)
      record.killedForTimeout = true
      killJobProcessGroup(record.pid, child)
    }
  }
}

async function updateThreadJobStatusMessage(key, jobsForThread, now) {
  const toShow = selectStatusRenderJobs(jobsForThread)
  if (!toShow.length) return
  const text = renderJobsStatusMessage(toShow, now, { staleMs: JOB_HEARTBEAT_STALE_MS })
  let delivered = lastRenderedJobsText.get(key) === text
  if (!delivered) {
    const { chatId, threadId } = parseThreadKey(key)
    const messageId = state.jobStatusMessages[key]
    try {
      if (messageId != null) {
        await tg('editMessageText', { chat_id: chatId, message_id: messageId, text })
      } else {
        const sent = await tg('sendMessage', { chat_id: chatId, text, ...threadIdParam(threadId) })
        state.jobStatusMessages[key] = sent.message_id
      }
      lastRenderedJobsText.set(key, text)
      delivered = true
    } catch (e) {
      if (/message is not modified/i.test(e.message)) {
        delivered = true
      } else {
        log('failed to update job status message', key, e.message)
        // Stop retrying a message id that may no longer be editable (deleted, expired edit window, ...) — fall back to a fresh sendMessage next sweep instead of retrying the same dead id forever.
        if (messageId != null) delete state.jobStatusMessages[key]
      }
    }
  }
  // Only stop tracking a fully-finished thread once its final summary was actually delivered — a failed edit/send must keep retrying on the next sweep instead of being silently lost.
  if (delivered && !toShow.some(isJobActive)) {
    for (const job of toShow) job.reported = true
    delete state.jobStatusMessages[key]
    lastRenderedJobsText.delete(key)
  }
}

// One bot message per thread with jobs to report on, live-edited in place.
async function updateJobStatusMessages() {
  const now = Date.now()
  const entries = Object.entries(groupJobsByThread(state.jobs))
  if (!entries.length) return
  await Promise.all(entries.map(([key, jobsForThread]) => jobStatusQueue.enqueue(key, () => updateThreadJobStatusMessage(key, jobsForThread, now))))
  saveState(state)
}

let sweepJobsInFlight = false

// Guards against an overlapping setInterval tick re-reading a spec file a slow await (e.g. a rejection notice) hasn't gotten around to deleting yet.
async function sweepJobs() {
  if (sweepJobsInFlight) return
  sweepJobsInFlight = true
  try {
    await pickUpNewJobSpecs()
    checkRunningJobs()
    await updateJobStatusMessages()
  } finally {
    sweepJobsInFlight = false
  }
}

// A job left "running" in state.json on boot might still be alive (its process group outlives the bridge) or might not.
function reconcileJobsOnBootAndReport() {
  const { jobs, deadJobIds } = reconcileJobsOnBoot(state.jobs, isPidAlive, Date.now())
  state.jobs = jobs
  saveState(state)
  for (const jobId of deadJobIds) finalizeJob(jobId, state.jobs[jobId])
}

async function downloadAttachment(attachment) {
  if (exceedsAttachmentLimit(attachment.size)) {
    return { error: `attachment is ${attachment.size} bytes, over Telegram's ${MAX_ATTACHMENT_BYTES} byte bot-download cap` }
  }
  try {
    const file = await tg('getFile', { file_id: attachment.fileId })
    if (!file.file_path) return { error: 'Telegram returned no file_path for this attachment' }
    const res = await fetchWithTimeout(
      fetch,
      `${TELEGRAM_API_ROOT}/file/bot${botToken}/${file.file_path}`,
      {},
      FILE_TRANSFER_TIMEOUT_MS
    )
    if (!res.ok) return { error: `download failed: HTTP ${res.status}` }
    const buf = Buffer.from(await res.arrayBuffer())
    mkdirSync(inboxDir, { recursive: true })
    const filename = buildInboxFilename(Date.now(), file.file_unique_id, file.file_path, attachment.kind)
    const filePath = path.join(inboxDir, filename)
    writeFileSync(filePath, buf)
    return { path: filePath }
  } catch (e) {
    return { error: e.message }
  }
}

function runSpawn(cmd, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    // detached so a timeout SIGKILLs the whole process group, not just this direct child (mirrors runClaude's cancel()).
    const child = spawn(cmd, args, { detached: true })
    let err = ''
    child.stderr.on('data', d => (err = appendCapped(err, d, 2000)))
    let timedOut = false
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch (e) {
            log(`runSpawn: SIGKILL failed for ${cmd}`, e.message)
          }
        }, timeoutMs)
      : null
    child.on('error', e => {
      if (timer) clearTimeout(timer)
      reject(e)
    })
    child.on('close', code => {
      if (timer) clearTimeout(timer)
      if (timedOut) return reject(Object.assign(new Error(`${cmd} timed out after ${timeoutMs}ms`), { timedOut: true }))
      if (code === 0) resolve()
      else reject(new Error(`${cmd} exited ${code}: ${err.slice(-500).trim()}`))
    })
  })
}

async function transcribeVoice(filePath) {
  mkdirSync(tmpDir, { recursive: true })
  const base = path.join(tmpDir, `${Date.now()}-${path.basename(filePath, path.extname(filePath))}`)
  const wavPath = `${base}.wav`
  const txtPath = `${base}.txt`
  try {
    await runSpawn('ffmpeg', buildFfmpegConvertArgs(filePath, wavPath), SUBPROCESS_TIMEOUT_MS)
    const modelPath = expandHome(voiceTranscriptionConfig.modelPath, homedir())
    await runSpawn(
      voiceTranscriptionConfig.whisperBin,
      buildWhisperArgs(wavPath, modelPath, voiceTranscriptionConfig.language, base),
      SUBPROCESS_TIMEOUT_MS
    )
    return { text: parseWhisperTranscript(readFileSync(txtPath, 'utf8')) }
  } catch (e) {
    return { error: e.message }
  } finally {
    rmSync(wavPath, { force: true })
    rmSync(txtPath, { force: true })
  }
}

async function downloadAttachmentLogged(attachment) {
  const result = await downloadAttachment(attachment)
  if (result.error) log('attachment download failed', attachment.kind, result.error)
  return result
}

async function transcribeVoiceLogged(filePath) {
  const transcription = await transcribeVoice(filePath)
  if (transcription.error) log('voice transcription failed', transcription.error)
  return transcription
}

// Shared one-shot `claude -p --output-format json` runner for annotateProsody and the stale-job diagnosis check below; never rejects, resolves null on any failure/timeout/bad-output.
function runOneShotClaudePrompt(prompt, authMode, timeoutMs, modelArgs, label) {
  return new Promise(resolve => {
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    // detached, same as runClaude/runSpawn, so a timeout SIGKILLs the whole process group rather than leaving a reparented tool-call subprocess running
    // stdin explicitly closed (not an unwritten pipe): an open stdin pipe makes the claude CLI wait ~3s for input before proceeding, even though this call never writes to it.
    const child = spawn('claude', ['-p', prompt, ...modelArgs, '--output-format', 'json', '--permission-mode', 'bypassPermissions', '--strict-mcp-config', '--tools', ''], {
      cwd,
      env: buildChildEnv(process.env, authMode),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      log(`${label} timed out`)
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch (e) {
        log(`${label}: kill failed`, e.message)
      }
      finish(null)
    }, timeoutMs)
    child.stdout.on('data', d => (out += d))
    child.stderr.on('data', d => (err += d))
    child.on('error', e => {
      log(`${label} spawn failed`, e.message)
      finish(null)
    })
    child.on('close', code => {
      if (code !== 0) {
        log(`${label} exited`, code, err.slice(0, 500))
        return finish(null)
      }
      try {
        const parsed = JSON.parse(out)
        finish(typeof parsed.result === 'string' ? parsed.result.trim() : null)
      } catch (e) {
        log(`${label}: failed to parse result`, e.message)
        finish(null)
      }
    })
  })
}

async function annotateProsody(text, authMode) {
  return runOneShotClaudePrompt(buildProsodyAnnotationPrompt(text), authMode, PROSODY_ANNOTATION_TIMEOUT_MS, ['--model', 'haiku'], 'prosody annotation')
}

// Keyed by thread key so two quick turns in the same still-untitled topic can't both rename it at once.
const topicRenamesInFlight = new Set()

// Fire-and-forget: called without awaiting at the turn's call site, so this never delays the user's reply. Never throws — every failure (generation, editForumTopic) is caught and logged.
async function renameTopic(key, chatId, threadId, sessionId, userText, assistantText, authMode) {
  const stored = state.topicTitles[key]
  if (!shouldRenameTopic({ storedSessionId: stored?.sessionId ?? null, currentSessionId: sessionId })) return
  if (topicRenamesInFlight.has(key)) return
  topicRenamesInFlight.add(key)
  try {
    const raw = await runOneShotClaudePrompt(
      buildTopicTitlePrompt(userText, assistantText),
      authMode,
      TOPIC_TITLE_TIMEOUT_MS,
      ['--model', 'haiku'],
      'topic title generation'
    )
    const title = sanitizeTopicTitle(raw)
    // every branch below records the attempt under this session id (title null on failure) — even a bad generation or a persistent editForumTopic failure (e.g. the bot lacks "Manage Topics" rights) must not be retried every turn for the rest of this session
    if (!title) {
      state.topicTitles[key] = { sessionId, title: null }
    } else {
      try {
        await tg('editForumTopic', { chat_id: chatId, message_thread_id: threadId, name: title })
        state.topicTitles[key] = { sessionId, title }
      } catch (e) {
        log('editForumTopic failed', key, e.message)
        state.topicTitles[key] = { sessionId, title: null }
      }
    }
    saveState(state)
  } finally {
    topicRenamesInFlight.delete(key)
  }
}

function maybeRenameTopic(key, chatId, threadId, sessionId, userText, assistantText, authMode) {
  renameTopic(key, chatId, threadId, sessionId, userText, assistantText, authMode).catch(e => log('topic rename failed', key, e.message))
}

// Never throws — resolves '' on any failure/timeout/missing tool, since that's just "no signal" for the stale-job diagnosis below, not an error worth failing over.
function captureCommandOutput(cmd, args, cwd, timeoutMs = JOB_STALE_DIAGNOSIS_SUBPROCESS_TIMEOUT_MS) {
  return new Promise(resolve => {
    let out = ''
    let done = false
    let timer
    const finish = value => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(value)
    }
    let child
    try {
      // detached, same as runOneShotClaudePrompt/runSpawn, so a timeout SIGKILLs the whole process group rather than leaking a reparented grandchild (e.g. a hung gh credential helper)
      child = spawn(cmd, args, { cwd, detached: true })
    } catch {
      return finish('')
    }
    timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {}
      finish('')
    }, timeoutMs)
    child.stdout?.on('data', d => (out += d))
    child.on('error', () => finish(''))
    child.on('close', code => finish(code === 0 ? out.trim() : ''))
  })
}

// Best-effort git branch + open-PR lookup for the job's own working directory, for the stale-job diagnosis prompt. Resolves { branch: null, prUrl: null, prNumber: null } for anything that isn't a git repo, or where gh has nothing to say.
async function gatherJobGitSignal(jobCwd) {
  const isRepo = await captureCommandOutput('git', ['rev-parse', '--is-inside-work-tree'], jobCwd)
  if (isRepo !== 'true') return { branch: null, prUrl: null, prNumber: null }
  const branch = (await captureCommandOutput('git', ['rev-parse', '--abbrev-ref', 'HEAD'], jobCwd)) || null
  if (!branch || branch === 'HEAD') return { branch, prUrl: null, prNumber: null }
  const prJson = await captureCommandOutput('gh', ['pr', 'view', branch, '--json', 'number,url'], jobCwd)
  if (!prJson) return { branch, prUrl: null, prNumber: null }
  try {
    const pr = JSON.parse(prJson)
    return { branch, prUrl: pr.url ?? null, prNumber: pr.number ?? null }
  } catch {
    return { branch, prUrl: null, prNumber: null }
  }
}

// Only reads the trailing chunk of a job's log file, not the whole thing — a long streaming job's log can be large, and this runs on a recurring (if throttled) timer.
function readJobLogTail(logPath, maxBytes = JOB_STALE_DIAGNOSIS_LOG_TAIL_BYTES) {
  let fd
  try {
    const size = statSync(logPath).size
    const length = Math.min(size, maxBytes)
    const buf = Buffer.alloc(length)
    fd = openSync(logPath, 'r')
    const bytesRead = readSync(fd, buf, 0, length, size - length)
    const text = buf.toString('utf8', 0, bytesRead)
    // a tail read starting mid-file can land inside a multi-byte UTF-8 character, decoding as a leading replacement char rather than a truncated one
    return size - length > 0 ? text.replace(/^�+/, '') : text
  } catch {
    return ''
  } finally {
    if (fd != null) closeSync(fd)
  }
}

async function notifyJobLooksStuck(record) {
  if (!isThreadKeyAuthorized(record.notifyThreadKey)) return
  const { chatId, threadId } = parseThreadKey(record.notifyThreadKey)
  await tg('sendMessage', { chat_id: chatId, text: buildStaleJobAlertMessage(record), ...threadIdParam(threadId) })
}

// Never throws — any failure just leaves the bare no-output line showing, since this must never delay or break the shared sweepJobs loop every bot uses.
async function runStaleJobDiagnosis(jobId, record) {
  const now = Date.now()
  const prevNotifiedAt = record.staleDiagnosis?.notifiedAt ?? null
  // Identifies this particular stale spell: lastHeartbeatAt only moves when the job actually recovers, so an unchanged value at write-back time means the same spell is still ongoing.
  const spellStartedAt = record.lastHeartbeatAt
  let phrase = null
  let looksStuckOrFailed = false
  try {
    // Re-checked here (the pid may have died since checkRunningJobs' own check earlier this tick) so a job that's already gone is left to the next sweep tick's alive-check instead of being diagnosed.
    if (isPidAlive(record.pid)) {
      const logTail = readJobLogTail(record.logPath)
      const jobCwd = record.cwd ? expandHome(record.cwd, homedir()) : cwd
      const { branch, prUrl, prNumber } = await gatherJobGitSignal(jobCwd)
      const staleSinceMs = now - (record.lastHeartbeatAt ?? record.startedAt ?? now)
      const prompt = buildStaleDiagnosisPrompt({ description: record.description, staleSinceMs, logTail, branch, prUrl, prNumber })
      const raw = await runOneShotClaudePrompt(
        prompt,
        currentAuthMode(),
        JOB_STALE_DIAGNOSIS_MODEL_TIMEOUT_MS,
        ['--model', 'haiku'],
        'stale job diagnosis'
      )
      const diagnosis = raw ? parseStaleDiagnosisResponse(raw) : null
      if (diagnosis) {
        phrase = diagnosis.phrase
        looksStuckOrFailed = diagnosis.looksStuckOrFailed
      }
    }
  } catch (e) {
    log('stale job diagnosis failed', jobId, e.message)
  }

  // Re-read from state, not the `record` this was triggered with, since it may have changed identity while this was in flight; bail if the job finished, recovered, or moved on to a later stale spell than the one just diagnosed.
  const current = state.jobs[jobId]
  if (!current || !isJobActive(current) || current.lastHeartbeatAt !== spellStartedAt || computeHeartbeatState(current, now) !== 'stale') return
  const shouldNotify = looksStuckOrFailed && !prevNotifiedAt
  current.staleDiagnosis = { checkedAt: now, phrase, looksStuckOrFailed, notifiedAt: shouldNotify ? now : prevNotifiedAt }
  saveState(state)
  updateJobStatusMessages().catch(e => log('updateJobStatusMessages failed', e.message))
  if (shouldNotify) {
    await notifyJobLooksStuck(current).catch(e => log('failed to send stale-job alert', jobId, e.message))
  }
}

// jobId -> in-flight stale-heartbeat diagnosis promise guard, so an overlapping sweep tick (the diagnosis call itself can run longer than one JOB_SWEEP_INTERVAL_MS tick) can't spawn a second concurrent check for the same job before the first lands.
const jobStaleDiagnosisInFlight = new Set()

// Fire-and-forget by design: checkRunningJobs (and therefore sweepJobs) must never wait on this.
function maybeRunStaleJobDiagnosis(jobId, record, now) {
  if (jobStaleDiagnosisInFlight.has(jobId)) return
  if (!shouldRunStaleDiagnosis(record, now)) return
  jobStaleDiagnosisInFlight.add(jobId)
  runStaleJobDiagnosis(jobId, record)
    .catch(e => log('stale job diagnosis failed', jobId, e.message))
    .finally(() => jobStaleDiagnosisInFlight.delete(jobId))
}

// Fish's S2-family models (incl. the s2.1-pro-free default) read [bracket] tags as markup; older/other model ids may just speak them literally.
function supportsFishProsodyTags(voiceReplyConfig) {
  return voiceReplyConfig.provider === 'fish' && String(voiceReplyConfig.modelId ?? '').startsWith('s2')
}

async function sendVoiceReply(chatId, text, replyToMessageId, threadId, { alreadyPlain = false, richMessage = null } = {}) {
  // Annotated after truncateForSpeech (below), not before: truncating an already-tagged string risks slicing a tag in half and reading a stray literal "[" aloud.
  let speechText = truncateForSpeech(resolveSpeechText(text, richMessage, alreadyPlain), voiceReplyConfig.maxTtsChars)
  if (!speechText) return { ok: false, messageIds: [], error: 'nothing to say' }
  if (supportsFishProsodyTags(voiceReplyConfig)) {
    const annotated = await annotateProsody(speechText, currentAuthMode())
    if (annotated && annotationPreservesText(speechText, annotated)) {
      speechText = annotated
    } else if (annotated) {
      log('prosody annotation discarded: text changed after stripping tags')
    }
  }
  let apiKey
  try {
    apiKey = readFileSync(expandHome(voiceReplyConfig.apiKeyPath, homedir()), 'utf8').trim()
  } catch {
    log('voice reply skipped: no TTS api key at', voiceReplyConfig.apiKeyPath)
    return { ok: false, messageIds: [], error: 'no TTS api key configured' }
  }
  try {
    const globalFishVoice = voiceReplyConfig.provider === 'fish' ? currentFishVoice() : null
    const effectiveVoiceReplyConfig = { ...voiceReplyConfig, voiceId: resolveActiveFishVoiceId(globalFishVoice, voiceReplyConfig.voiceId) }
    const { url, headers, body } = buildVoiceReplyRequestOptions(speechText, effectiveVoiceReplyConfig, apiKey)
    const res = await fetchWithTimeout(fetch, url, { method: 'POST', headers, body }, TTS_REQUEST_TIMEOUT_MS)
    if (!res.ok) throw new Error(`TTS request failed: HTTP ${res.status}`)
    const buf = Buffer.from(await res.arrayBuffer())
    mkdirSync(outboxDir, { recursive: true })
    const filePath = path.join(outboxDir, buildOutboxFilename(Date.now(), chatId))
    writeFileSync(filePath, buf)
    const form = new FormData()
    form.append('chat_id', chatId)
    form.append('voice', new Blob([buf]), path.basename(filePath))
    if (replyToMessageId != null) {
      form.append('reply_parameters', JSON.stringify({ message_id: replyToMessageId, allow_sending_without_reply: true }))
    }
    appendThreadId(form, threadId)
    const sendRes = await fetchWithTimeout(fetch, `${API}/sendVoice`, { method: 'POST', body: form }, FILE_TRANSFER_TIMEOUT_MS)
    const data = await sendRes.json()
    if (!data.ok) throw new Error(data.description)
    const messageIds = data.result?.message_id != null ? [data.result.message_id] : []
    return { ok: true, messageIds }
  } catch (e) {
    log('sendVoiceReply failed', e.message)
    return { ok: false, messageIds: [], error: e.message }
  }
}

// Uses the same Fish Audio API key as sendVoiceReply's fish branch — this picker is Fish-only (gated at call sites on voiceReplyConfig.provider === 'fish'), never invoked for elevenlabs.
async function fetchFishVoicesPage(pageNumber) {
  const apiKey = readFileSync(expandHome(voiceReplyConfig.apiKeyPath, homedir()), 'utf8').trim()
  const url = buildFishVoiceListUrl({ pageNumber, pageSize: FISH_VOICES_PAGE_SIZE })
  const res = await fetchWithTimeout(fetch, url, { headers: { Authorization: `Bearer ${apiKey}` } }, TTS_REQUEST_TIMEOUT_MS)
  if (!res.ok) throw new Error(`fish voice list request failed: HTTP ${res.status}`)
  const data = await res.json()
  return {
    voices: parseFishVoiceListResponse(data),
    hasNext: Boolean(data.has_more),
  }
}

// Drives one Telegram message's live "⏳ working…" placeholder: a progress tracker plus
// the periodic editMessageText loop that renders it. Used both for the root placeholder
// of a run and for each parallel subagent (Agent tool) placeholder spawned during it.
function createPlaceholderController(
  chatId,
  initialMessageId,
  sharedGate = null,
  keyboard = null,
  initialStatus = DEFAULT_WORKING_STATUS,
  initialCheckpointLines = [],
  getTranscript = () => null
) {
  let messageId = initialMessageId
  // mutable: lets setKeyboard() update an already-streaming placeholder's Join count outside the periodic tick
  let currentKeyboard = keyboard
  const tracker = createProgressTracker(initialStatus, {
    renderTranscript: (historyLines, liveText, fullTexts) => renderRichTranscript(historyLines, liveText, { fullTexts }),
    initialCheckpointLines,
    heartbeat: true,
  })
  let sending = false
  let pending
  // consecutive non-rate-limit rich-tier failures before giving up on it for the rest of this turn
  let richFailureStreak = 0
  const RICH_TIER_FAILURE_THRESHOLD = 3

  // 'ok' covers success, a no-op, or an already-handled rate-limit; otherwise the failure message, for the caller to act on
  async function attemptEdit(method, params, rateLimitLabel) {
    try {
      await tg(method, params)
      return 'ok'
    } catch (e) {
      const { notModified, retryAfterMs } = parseTelegramEditError(e.message)
      if (notModified) return 'ok'
      if (retryAfterMs != null) {
        statusUpdater.pauseFor(retryAfterMs)
        log(`${rateLimitLabel} rate-limited, pausing streaming updates`, e.message)
        return 'ok'
      }
      return e.message
    }
  }

  async function sendTiered(text, isTrackerRendered) {
    if (richFailureStreak < RICH_TIER_FAILURE_THRESHOLD) {
      const richText = isTrackerRendered && typeof text === 'string' ? withTranscriptHeader(getTranscript(), text) : text
      const { method, params } = buildRichReplyCall(chatId, richText, null, messageId, null, currentKeyboard)
      const outcome = await attemptEdit(method, params, 'rich editMessageText')
      if (outcome === 'ok') {
        richFailureStreak = 0
        return
      }
      richFailureStreak += 1
      log('rich editMessageText failed, falling back to a plain-text status', outcome)
    }
    if (messageId == null) return // may have gone null while the rich attempt above was in flight
    // a tracker-rendered snapshot's mixed escaping proved unsafe to down-convert faithfully (3 review rounds, 3 different content-corrupting bugs) — a simple, honest status instead; an explicit plain string (e.g. "done"/"failed") has no such risk and is sent as-is.
    const classicText = isTrackerRendered ? '⏳ still working — having trouble refreshing the live progress view' : text
    const classicParams = buildPlaceholderEditParams(chatId, messageId, classicText, false, currentKeyboard)
    const outcome = await attemptEdit('editMessageText', classicParams, 'editMessageText')
    if (outcome !== 'ok') log('editMessageText plain-text fallback failed', outcome)
  }

  async function editPlaceholder({ text, isTrackerRendered = true }) {
    if (messageId == null) return
    if (sending) {
      pending = { text, isTrackerRendered }
      return
    }
    sending = true
    try {
      await sendTiered(text, isTrackerRendered)
      // held across any wait below too, so a call arriving mid-pause coalesces instead of racing a second send
      while (pending !== undefined && messageId != null) {
        if (sharedGate?.isPaused()) {
          await new Promise(resolve => setTimeout(resolve, STREAM_EDIT_INTERVAL_MS))
          continue
        }
        const next = pending
        pending = undefined
        await sendTiered(next.text, next.isTrackerRendered)
      }
    } finally {
      sending = false
    }
  }

  async function pushKeyboard(kb) {
    currentKeyboard = kb
    if (messageId == null) return
    const outcome = await attemptEdit(
      'editMessageReplyMarkup',
      { chat_id: chatId, message_id: messageId, reply_markup: kb },
      'editMessageReplyMarkup'
    )
    if (outcome !== 'ok') log('editMessageReplyMarkup failed', outcome)
  }

  const statusUpdater = createStatusUpdater({
    getStatus: () => tracker.snapshot(),
    onUpdate: latestStatus => editPlaceholder(latestStatus),
    initialStatus: tracker.snapshot(),
    intervalMs: STREAM_EDIT_INTERVAL_MS,
    sharedGate,
  })

  return {
    tracker,
    editPlaceholder,
    statusUpdater,
    ingest(event) {
      tracker.ingest(event)
    },
    // subagent placeholders are registered before their sendMessage call resolves
    // (see routeEvent), so their messageId isn't known yet at construction time
    setMessageId(id) {
      messageId = id
    },
    setKeyboard(kb) {
      currentKeyboard = kb
    },
    pushKeyboard,
  }
}

function isAuthorizedMessage(msg, { bypassMention = false } = {}) {
  const chatId = String(msg.chat.id)
  const userId = String(msg.from?.id ?? '')
  if (isGroupChatType(msg.chat.type)) {
    const policy = resolveGroupPolicy(groupsConfig, chatId)
    // a synthetic merged message (or a same-sender fragment still buffering under one) isn't itself a fresh @mention, but the burst it belongs to already passed the mention gate to start
    const effectivePolicy = (msg.isSyntheticMerge || bypassMention) && policy ? { ...policy, requireMention: false } : policy
    if (!shouldHandleGroupMessage(msg, effectivePolicy, botIdentity.username, botIdentity.id)) {
      log('dropped group message', chatId, 'policy not satisfied for user', userId)
      return false
    }
    return true
  }
  if (!allowedUserIds.includes(userId)) {
    log('dropped message from non-allowed user', userId)
    return false
  }
  return true
}

async function withTypingIndicator(chatId, threadId, fn) {
  const chatActionParams = { chat_id: chatId, action: 'typing', ...threadIdParam(threadId) }
  let typingAlive = true
  const typing = setInterval(() => {
    if (typingAlive) tg('sendChatAction', chatActionParams).catch(() => {})
  }, 4000)
  await tg('sendChatAction', chatActionParams).catch(() => {})
  try {
    return await fn()
  } finally {
    typingAlive = false
    clearInterval(typing)
  }
}

// shared by every turn-start placeholder send, so the sendMessage/params pairing can't drift between call sites
async function sendWorkingPlaceholder(chatId, workingStatus, replyToMessageId, keyboard, threadId, failLogLabel) {
  try {
    const placeholder = await tg('sendMessage', buildWorkingPlaceholderParams(chatId, workingStatus, replyToMessageId, keyboard, threadId))
    return placeholder.message_id
  } catch (e) {
    log(failLogLabel, e.message)
    return null
  }
}

// shared by handleMessage and handleContinue, so both get the same progress/cancel/continue plumbing; run is a pre-created, pre-registered activeRuns entry (see addPendingJoinMessage/handleJoinTap)
async function runClaudeTurn(
  chatId,
  key,
  threadId,
  run,
  {
    prompt,
    sessionId,
    authMode,
    modelConfig,
    priorSession,
    workingStatus,
    botMessageIds,
    originMessageId = null,
    reactionMessageIds = originMessageId != null ? [originMessageId] : [],
    isCompact = false,
    isResume = false,
    checkpointHistory = [],
    turnMeta = {},
  }
) {
  const cancelKeyboard = buildRunKeyboard(chatId, run)
  let currentPlaceholderId = run.placeholderId
  if (currentPlaceholderId != null && isResume) {
    // the placeholder still shows the progress log from before cancelling — swap only the button, keep the text
    await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: currentPlaceholderId, reply_markup: cancelKeyboard }).catch(() => {})
  }

  // shared by root + every subagent placeholder below, so a 429 on any one of them backs off every concurrent edit loop writing to this chat
  const chatRateGate = createChatRateGate()
  const rootController = createPlaceholderController(chatId, currentPlaceholderId, chatRateGate, cancelKeyboard, workingStatus, checkpointHistory, () => run.transcript)
  run.pushKeyboard = kb => rootController.pushKeyboard(kb)

  // one placeholder message per parallel subagent (Agent tool call), keyed by that
  // tool_use's id; created when it starts, deleted once its tool_result comes back
  const subagentControllers = new Map()

  let lazyPlaceholderStarted = false
  async function routeEvent(event) {
    const parentId = event?.parent_tool_use_id ?? null
    const parentEntry = parentId ? subagentControllers.get(parentId) : null
    ;(parentEntry ? parentEntry.controller : rootController).ingest(event)

    // first visible output of the turn: only now does the progress message appear
    if (!lazyPlaceholderStarted && currentPlaceholderId == null && !run.finished && !parentId && (event?.type === 'assistant' || event?.type === 'stream_event')) {
      lazyPlaceholderStarted = true
      const kb = buildRunKeyboard(chatId, run)
      const id = await sendWorkingPlaceholder(chatId, workingStatus, originMessageId, kb, threadId, 'failed to send lazy working placeholder')
      if (id != null) {
        currentPlaceholderId = id
        run.placeholderId = id
        botMessageIds.push(id)
        rootController.setMessageId(id)
        rootController.setKeyboard(kb)
        await rootController.editPlaceholder(rootController.tracker.snapshot()).catch(() => {})
      }
    }

    for (const block of extractNewSubagentBlocks(event, subagentControllers)) {
      const controller = createPlaceholderController(chatId, null, chatRateGate)
      const messageIdPromise = tg('sendMessage', {
        chat_id: chatId,
        text: DEFAULT_WORKING_STATUS,
        disable_notification: true,
        ...(currentPlaceholderId != null ? { reply_parameters: { message_id: currentPlaceholderId, allow_sending_without_reply: true } } : {}),
        ...threadIdParam(threadId),
      })
        .then(sub => {
          controller.setMessageId(sub.message_id)
          return sub.message_id
        })
        .catch(e => {
          log('failed to send subagent placeholder', e.message)
          return null
        })
      // register synchronously, *before* the sendMessage above settles: extractNewSubagentBlocks
      // is dedup'd against this map, and every event is routed through its own fire-and-forget
      // microtask (see runClaude's onEvent), so a later event for this same subagent id must see
      // it as already-tracked immediately rather than racing to spawn a duplicate placeholder
      subagentControllers.set(block.id, { controller, messageIdPromise })
    }

    for (const id of extractFinishedSubagentIds(event, subagentControllers)) {
      const entry = subagentControllers.get(id)
      if (!entry) continue
      subagentControllers.delete(id)
      entry.controller.statusUpdater.stop()
      const messageId = await entry.messageIdPromise
      if (messageId != null) {
        try {
          await tg('deleteMessage', { chat_id: chatId, message_id: messageId })
          entry.controller.setMessageId(null)
        } catch (e) {
          log('failed to delete subagent placeholder', e.message)
        }
      }
    }
  }

  let cancelled = false
  let continueArmed = false
  let getSessionId = () => null
  // hoisted above the try block so the catch's cancel/timeout fallback sees the latest attempt's id, not the turn's stale pre-retry one
  let resumeSessionId = sessionId
  try {
    if (run.finished) throw new Error('cancelled before the run could start')
    let result
    let markers
    let newSession = priorSession
    for (let attempt = 0; ; attempt++) {
      const claude = runClaude(attempt === 0 ? prompt : EMPTY_RETRY_NUDGE, resumeSessionId, event => routeEvent(event), authMode, modelConfig, key)
      getSessionId = claude.getSessionId
      run.cancel = () => {
        if (cancelled) return
        cancelled = true
        run.finished = true
        claude.cancel()
      }
      result = await claude.promise
      // claude can catch SIGTERM and still emit a result event before exiting, so a resolved promise doesn't rule out a cancel
      if (cancelled) {
        const err = new Error('cancelled after the run had already produced a result')
        err.cancelledResult = result
        throw err
      }
      newSession = accumulateAttemptCost(newSession, key, result)
      markers = extractResponseMarkers(result.result)
      if (!shouldRetryEmptyResult(result, markers, isCompact) || attempt >= MAX_EMPTY_RESULT_RETRIES) break
      log('claude returned an empty result with no error, retrying the turn', key, `attempt ${attempt + 1}`)
      resumeSessionId = result.session_id ?? resumeSessionId
    }
    run.finished = true
    // no finalStatus edit: the placeholder gets deleted outright below, once the real reply is sent
    rootController.statusUpdater.stop()
    const { text: cleanedResult, attachPaths, reactionEmoji, checkin, noReply } = markers
    const costWarningCrossed = newSession && crossedCostThreshold(priorSession?.costUsd ?? 0, newSession.costUsd, costWarnUsd)
    // NO_REPLY only ever suppresses an otherwise-empty, otherwise-unremarkable turn — an error, /compact, or a cost warning always still gets sent
    const suppressReply = noReply && !cleanedResult && !result.is_error && !isCompact && !costWarningCrossed
    let replyText = result.is_error
      ? `⚠️ ${cleanedResult || 'error'}`
      : isCompact
        ? `✅ conversation compacted.${cleanedResult ? `\n\n${cleanedResult}` : ''}`
        : (cleanedResult || '⚠️ empty response, even after a retry — please try rephrasing.')
    if (costWarningCrossed) {
      replyText = `${buildCostWarning(newSession.costUsd, costWarnUsd)}\n\n${replyText}`
    }
    if (!suppressReply) {
      // only the plain successful reply gets the button — not errors/compact/cost-warnings/empty replies, and never when audio is already sent automatically
      const showListenButton =
        !result.is_error && !isCompact && !costWarningCrossed && cleanedResult && !isVoiceReplyEnabled(state.voiceReply, key)
      const keyboard = showListenButton ? buildListenKeyboard(chatId) : null
      // new message, not an edit of the placeholder, so Telegram pushes a notification
      botMessageIds.push(...(await sendReply(chatId, replyText, originMessageId, null, threadId, keyboard)))
    }
    if (currentPlaceholderId != null && run.transcriptQuoteHtml) {
      // the placeholder is also the transcript message — keep it, drop the progress log (setMessageId(null) stops any queued progress edit)
      rootController.setMessageId(null)
      const { method, params } = buildRichReplyCall(chatId, withTranscriptHeader(run.transcript, '').trim(), null, currentPlaceholderId, null, null)
      await tg(method, params).catch(async e => {
        log('failed to restore collapsed transcript, falling back to quote', e.message)
        await tg('editMessageText', buildPlaceholderEditParams(chatId, currentPlaceholderId, run.transcriptQuoteHtml, true)).catch(() => {})
      })
    } else if (currentPlaceholderId != null) {
      // only untrack on a confirmed delete, so a failed one still gets the finally block's cleanup + a rewind retry
      try {
        await tg('deleteMessage', { chat_id: chatId, message_id: currentPlaceholderId })
        const idx = botMessageIds.indexOf(currentPlaceholderId)
        if (idx !== -1) botMessageIds.splice(idx, 1)
        currentPlaceholderId = null
        run.placeholderId = null
        // so a streaming edit still in flight (or queued behind one) can't reattach anything to a message that's gone
        rootController.setMessageId(null)
      } catch (e) {
        log('failed to delete working placeholder', e.message)
        // fall back to a terminal status edit so a stuck delete doesn't leave a stale phrase forever
        await rootController.editPlaceholder({ text: result.is_error ? '❌ failed' : '✅ done', isTrackerRendered: false })
      }
    }
    if (!result.is_error) {
      // kicked off first, before any awaited Telegram call below, since it's fire-and-forget and the sooner it starts the sooner it lands
      if (shouldAttemptTopicRename({ threadId, autoRenameTopics: config.autoRenameTopics, isCompact, isResume, cleanedResult })) {
        maybeRenameTopic(key, chatId, threadId, newSession?.id ?? sessionId, run.promptText, cleanedResult, authMode)
      }
      botMessageIds.push(...(await sendAttachments(chatId, attachPaths, originMessageId, threadId)))
      if (isVoiceReplyEnabled(state.voiceReply, key)) {
        botMessageIds.push(...(await sendVoiceReply(chatId, cleanedResult, originMessageId, threadId)).messageIds)
      }
      if (checkin) scheduleCheckin(key, newSession?.id ?? sessionId, checkin)
    }
    if (reactionMessageIds.length) {
      // on success, clear the 👀 receipt reaction instead of swapping in a 👍 — the reply itself is the signal now
      const outcome = reactionEmoji || (result.is_error ? ERROR_REACTION : null)
      await Promise.all(reactionMessageIds.map(id => setReaction(chatId, id, outcome)))
    }
  } catch (e) {
    run.finished = true
    rootController.statusUpdater.stop()
    const wasMoveCancel = run.moveOutcome != null
    const moved = wasMoveCancel ? await run.moveOutcome : false
    if (moved) {
      rootController.setKeyboard({ inline_keyboard: [] })
      if (currentPlaceholderId != null) {
        await rootController.editPlaceholder({ text: MOVED_NOTE_TEXT, isTrackerRendered: false })
      } else {
        botMessageIds.push(...(await sendReply(chatId, MOVED_NOTE_TEXT, originMessageId, null, threadId).catch(() => [])))
      }
      await Promise.all(reactionMessageIds.map(id => setReaction(chatId, id, null)))
      // the thread is now empty of purpose: delete the whole topic (never General)
      if (threadId != null && Number(threadId) !== 1) {
        await tg('deleteForumTopic', { chat_id: chatId, message_thread_id: threadId }).catch(e =>
          log('failed to delete topic after move', e.message)
        )
      }
    } else if (cancelled || e.timedOut || wasMoveCancel) {
      // a hard kill often beats runClaude's own capturedSessionId to any stream line, so fall back to the resume id this turn was already given
      const resumableSessionId = e.cancelledResult?.session_id ?? getSessionId() ?? resumeSessionId
      if (resumableSessionId) {
        state.sessions[key] = accumulateSessionCost(
          normalizeSession(state.sessions[key]),
          resumableSessionId,
          e.cancelledResult?.total_cost_usd ?? 0
        )
      }
      if (currentPlaceholderId == null && resumableSessionId) {
        // the turn-start send must have failed (nothing to attach Continue to) — retry once, syncing the controller's keyboard first so the edit below doesn't clobber it with a stale one from construction time.
        const liveCancelKeyboard = buildRunKeyboard(chatId, run)
        currentPlaceholderId = await sendWorkingPlaceholder(
          chatId,
          workingStatus,
          originMessageId,
          liveCancelKeyboard,
          threadId,
          'failed to create placeholder for Continue after initial send failure'
        )
        if (currentPlaceholderId != null) {
          run.placeholderId = currentPlaceholderId
          botMessageIds.push(currentPlaceholderId)
          rootController.setMessageId(currentPlaceholderId)
          rootController.setKeyboard(liveCancelKeyboard)
          try {
            await rootController.editPlaceholder(rootController.tracker.snapshot())
          } catch (e) {
            log('failed to repaint placeholder after Continue retry', e.message)
          }
        }
      }
      if (currentPlaceholderId != null && resumableSessionId) {
        // leave the placeholder's progress log as-is — only the button changes, so Continue can pick up on the same visible history
        state.pendingContinue[key] = {
          sessionId: resumableSessionId,
          placeholderId: currentPlaceholderId,
          isCompact,
          checkpointHistory: capCheckpointHistoryFullText(rootController.tracker.historySnapshot()),
          ...turnMeta,
        }
        continueArmed = true
        await rootController.pushKeyboard(buildContinueKeyboard(chatId))
      } else {
        // cancelled wins if both raced (a manual cancel right as the turn timeout also fired) — it reflects user intent.
        const text = !cancelled && e.timedOut ? '⏱️ timed out' : '🚫 cancelled'
        botMessageIds.push(...(await sendReply(chatId, text, originMessageId, currentPlaceholderId, threadId).catch(() => [])))
      }
      saveState(state)
      if (resumableSessionId) syncConfigPin(key)
    } else {
      log('handleMessage error', e)
      botMessageIds.push(...(await sendReply(chatId, `⚠️ bridge error: ${e.message}`, originMessageId, currentPlaceholderId, threadId).catch(() => [])))
      if (reactionMessageIds.length) await Promise.all(reactionMessageIds.map(id => setReaction(chatId, id, ERROR_REACTION)))
    }
  } finally {
    rootController.statusUpdater.stop()
    activeRuns.delete(key)
    // avoid wiping the Continue button the catch block may have just attached above
    if (currentPlaceholderId != null && !continueArmed) {
      await rootController.pushKeyboard({ inline_keyboard: [] })
    }
    // safety net: normally every subagent's tool_result already deletes its own
    // placeholder as it happens; this only catches leftovers from a crash or a missed
    // event. Registration into subagentControllers happens synchronously (see routeEvent),
    // so any subagent spawned during the run is guaranteed to be in this map by now, even
    // if its sendMessage call is still in flight — hence awaiting messageIdPromise here too.
    await Promise.all(
      Array.from(subagentControllers.values()).map(async entry => {
        entry.controller.statusUpdater.stop()
        const messageId = await entry.messageIdPromise
        if (messageId != null) {
          await tg('deleteMessage', { chat_id: chatId, message_id: messageId })
            .then(() => entry.controller.setMessageId(null))
            .catch(() => {})
        }
      })
    )
    subagentControllers.clear()
  }

  return { cancelled, botMessageIds, sessionId: normalizeSession(state.sessions[key])?.id ?? null }
}

async function handleMessage(msg) {
  const chatId = String(msg.chat.id)
  const key = threadKey(chatId, msg)
  const threadId = resolveThreadId(msg)
  const userId = String(msg.from?.id ?? '')
  if (!isAuthorizedMessage(msg)) return
  logMessage('in', msg)
  // every authorized message supersedes whatever interrupted turn a Continue button was still offering, regardless of which branch below handles it
  await clearPendingContinue(chatId, key)
  const memberMessages = mediaGroupMembers(msg)
  const reactionMessageIds = resolveReactionMessageIds(memberMessages, msg.message_id)
  // a synthetic merged message's mediaGroupMessages is only its attachment subset, not the full batch, so it must never be tracked as a rebuildable album for future edits (a real Telegram album's mediaGroupMessages, by contrast, always covers every message in it)
  const albumMemberMessages = msg.isSyntheticMerge ? undefined : msg.mediaGroupMessages ?? undefined
  const attachments = memberMessages.map(extractAttachment).filter(Boolean)
  const attachment = attachments[0] ?? null
  const content = msg.text ?? msg.caption ?? null
  if (content == null && !attachment && isServiceMessage(msg)) {
    log('ignoring service message', key, msg.message_id)
    return
  }
  syncConfigPin(key)
  if (content == null && !attachment) {
    await sendReply(
      chatId,
      '(bridge v1 only handles text messages, photos, documents, voice, audio, and video — this message type is not supported yet)',
      msg.message_id,
      null,
      threadId
    ).catch(() => {})
    return
  }

  const rewindCommand = parseRewindCommand(content, botIdentity.username)
  if (rewindCommand) {
    await handleRewindCommand(msg, rewindCommand.text)
    return
  }

  const voiceToggle = parseVoiceToggleCommand(content, botIdentity.username)
  if (voiceToggle) {
    state.voiceReply = setVoiceReplyPreference(state.voiceReply, key, voiceToggle === 'on')
    saveState(state)
    await sendReply(chatId, buildVoiceToggleReply(voiceToggle === 'on'), msg.message_id, null, threadId).catch(() => {})
    return
  }

  const command = classifyCommand(content, botIdentity.username)

  if (command === 'reset') {
    delete state.sessions[key]
    delete state.pendingRisky[key]
    delete state.turns[key]
    cancelCheckin(key)
    clearJobOnDoneCheckinsForThread(key)
    saveState(state)
    syncConfigPin(key)
    await sendReply(chatId, '🔄 session reset — the next message starts a brand new conversation.', msg.message_id, null, threadId).catch(() => {})
    return
  }

  const session = normalizeSession(state.sessions[key])
  const sessionId = session?.id

  if (command === 'status') {
    await sendReply(chatId, formatStatusText(session, currentAuthMode()), msg.message_id, null, threadId).catch(() => {})
    return
  }

  if (command === 'compact' && !sessionId) {
    await sendReply(chatId, 'ℹ️ no active session to compact yet.', msg.message_id, null, threadId).catch(() => {})
    return
  }

  const fallbackMeta = {
    messageId: msg.message_id,
    user: sanitizeAttr(msg.from?.username ?? userId),
    ts: new Date((msg.date ?? 0) * 1000).toISOString(),
    replyToMessageId: extractReplyToMessageId(msg),
    quotedText: extractQuotedText(msg),
  }

  let promptText = content ?? ''
  let meta = fallbackMeta
  if (command === null) {
    const pendingEntry = state.pendingRisky[key]
    const decision = evaluateRiskyGuard(content ?? '', pendingEntry)
    if (decision.action === 'needsConfirmation') {
      state.pendingRisky[key] = { text: decision.text, ...fallbackMeta }
      saveState(state)
      await sendReply(chatId, buildRiskyCommandWarning(decision.match), msg.message_id, null, threadId).catch(() => {})
      return
    }
    if (pendingEntry) {
      delete state.pendingRisky[key]
      saveState(state)
    }
    meta = resolveMessageMeta(decision, pendingEntry, fallbackMeta)
    promptText = decision.text
  }
  if (!promptText && attachment) promptText = buildAttachmentsCaption(attachments)

  // every album member gets its own receipt reaction, not just the one whose id anchors this turn
  await Promise.all(reactionMessageIds.map(id => setReaction(chatId, id, RECEIPT_REACTION)))

  const workingStatus = DEFAULT_WORKING_STATUS
  // every message the bot posts for this turn, so a later rewind past this turn can delete them
  const botMessageIds = [...(msg.extraBotMessageIds ?? [])]
  const run = {
    cancel() {
      if (run.finished) return
      run.finished = true
    },
    promptText,
    // built from meta, not msg directly, so a CONFIRMed run's Join still threads to the original message, not the CONFIRM reply
    replyToMessage: meta.replyToMessageId != null ? { message_id: meta.replyToMessageId } : undefined,
    quotedText: meta.quotedText,
    placeholderId: null,
    pending: [],
    finished: false,
    backOrigin: shouldOfferBack({
      threadId,
      sessionId,
      msg,
      originMessageId: meta.messageId,
      threadActivity: state.threadActivity,
      chatId,
      key,
    }),
    moveOutcome: null,
    pushKeyboard: kb =>
      tg('editMessageReplyMarkup', { chat_id: chatId, message_id: run.placeholderId, reply_markup: kb }).catch(e =>
        log('failed to update join keyboard', e.message)
      ),
  }
  // registered before the placeholder exists so a slow attachment download/transcription doesn't hide the Join button
  activeRuns.set(key, run)

  const turnResult = await withTypingIndicator(chatId, threadId, async () => {
    // no placeholder yet: runClaudeTurn creates it lazily on the first streamed output (the 👀 reaction already acknowledges receipt)
    if (run.placeholderId != null) botMessageIds.push(run.placeholderId)

    const attachmentResults = attachments.length ? await Promise.all(attachments.map(downloadAttachmentLogged)) : []
    const attachmentResult = attachmentResults[0] ?? null

    let transcriptionError = null
    if (attachment?.kind === 'voice' && attachmentResult?.path) {
      const transcription = await transcribeVoiceLogged(attachmentResult.path)
      if (transcription.error) {
        transcriptionError = transcription.error
      } else {
        promptText = buildVoiceTranscriptText(transcription.text)
        run.promptText = promptText
        const quoteHtml = buildTranscriptQuoteHtml(transcription.text)
        if (quoteHtml) {
          // one message: the transcript shows as a plain quote now, and the progress controller later edits this same message (transcript collapsed on top, progress below)
          run.transcript = transcription.text
          run.transcriptQuoteHtml = quoteHtml
          const cancelKb = buildRunKeyboard(chatId, run)
          let ok = false
          if (run.placeholderId != null) {
            try {
              await tg('editMessageText', buildPlaceholderEditParams(chatId, run.placeholderId, quoteHtml, true, cancelKb))
              ok = true
            } catch (e) {
              log('failed to turn placeholder into transcript quote', e.message)
            }
          }
          if (!ok) {
            const quoteMessageId = await sendTranscriptQuote(chatId, quoteHtml, msg.message_id, threadId, cancelKb)
            if (quoteMessageId != null) {
              run.placeholderId = quoteMessageId
              botMessageIds.push(quoteMessageId)
            }
          }
        }
      }
    }

    const attachmentAttrs =
      attachments.length > 1
        ? buildMultiAttachmentAttrs(attachments, attachmentResults)
        : attachment
          ? {
              attachment_kind: attachment.kind,
              attachment_name: attachment.name,
              attachment_mime: attachment.mime,
              attachment_path: attachmentResult?.path,
              attachment_error: attachmentResult?.error,
              attachment_transcription_error: transcriptionError,
            }
          : {}

    const channelAttrs = {
      ...attachmentAttrs,
      // meta, not msg directly, so a CONFIRMed risky command keeps the original message's reply target
      reply_to_message_id: meta.replyToMessageId,
      quoted_text: meta.quotedText?.replace(/\s*\r?\n\s*/g, ' ¶ '),
    }

    const prompt =
      command === 'compact'
        ? content
        : buildChannelPrompt(chatId, meta.messageId, meta.user, meta.ts, promptText, channelAttrs)

    return runClaudeTurn(chatId, key, threadId, run, {
      prompt,
      sessionId,
      authMode: currentAuthMode(),
      modelConfig: currentModelConfig(key),
      priorSession: session,
      workingStatus,
      botMessageIds,
      originMessageId: msg.message_id,
      reactionMessageIds,
      isCompact: command === 'compact',
      turnMeta: {
        originMessageId: msg.message_id,
        anchorMessageId: meta.messageId,
        reactionMessageIds,
        memberMessages: albumMemberMessages,
      },
    })
  })

  state.turns = appendTurn(state.turns, key, {
    userMessageId: msg.message_id,
    memberMessages: albumMemberMessages,
    anchorMessageId: meta.messageId,
    sessionId: turnResult.sessionId,
    botMessageIds: turnResult.botMessageIds,
  })
  saveState(state)
}

async function handleContinue(chatId, key, threadId, pending) {
  const priorSession = normalizeSession(state.sessions[key])
  const workingStatus = DEFAULT_WORKING_STATUS
  const botMessageIds = [pending.placeholderId]
  const run = {
    cancel() {
      if (run.finished) return
      run.finished = true
    },
    promptText: buildContinuePrompt(),
    // a Continue tap has no originating message of its own to reply-thread from
    replyToMessage: undefined,
    placeholderId: pending.placeholderId,
    pending: [],
    finished: false,
    pushKeyboard: kb =>
      tg('editMessageReplyMarkup', { chat_id: chatId, message_id: run.placeholderId, reply_markup: kb }).catch(e =>
        log('failed to update join keyboard', e.message)
      ),
  }
  activeRuns.set(key, run)

  const turnResult = await withTypingIndicator(chatId, threadId, () =>
    runClaudeTurn(chatId, key, threadId, run, {
      prompt: buildContinuePrompt(),
      sessionId: pending.sessionId,
      authMode: currentAuthMode(),
      modelConfig: currentModelConfig(key),
      priorSession,
      workingStatus,
      botMessageIds,
      originMessageId: pending.originMessageId,
      reactionMessageIds: pending.reactionMessageIds,
      isCompact: pending.isCompact,
      isResume: true,
      checkpointHistory: pending.checkpointHistory ?? [],
      turnMeta: {
        originMessageId: pending.originMessageId,
        anchorMessageId: pending.anchorMessageId,
        reactionMessageIds: pending.reactionMessageIds,
        memberMessages: pending.memberMessages,
      },
    })
  )

  state.turns = appendTurn(state.turns, key, {
    userMessageId: pending.originMessageId,
    memberMessages: pending.memberMessages,
    anchorMessageId: pending.anchorMessageId,
    sessionId: turnResult.sessionId,
    botMessageIds: turnResult.botMessageIds,
  })
  saveState(state)
}

let botIdentity = { id: null, username: null }

async function addPendingJoinMessage(chatId, key, run, msg) {
  if (run.finished) return
  run.pending.push(msg)
  if (run.placeholderId == null) return
  const keyboard = buildRunKeyboard(chatId, run)
  await joinKeyboardQueue.enqueue(key, () => run.pushKeyboard(keyboard)).catch(() => {})
}

async function transcribeJoinFragment(msg) {
  const attachment = extractAttachment(msg)
  if (attachment?.kind !== 'voice') return { promptText: resolveJoinFragmentText(msg, null), transcript: null }
  const downloaded = await downloadAttachmentLogged(attachment)
  if (downloaded.error) return { promptText: resolveJoinFragmentText(msg, { error: downloaded.error }), transcript: null }
  const transcription = await transcribeVoiceLogged(downloaded.path)
  return {
    promptText: resolveJoinFragmentText(msg, transcription),
    transcript: transcription.error ? null : transcription.text,
  }
}

// Shared by the Join feature and the arrival-time text-batch debounce below: merges a batch of raw messages into one synthetic message handleMessage can run as a single turn, transcribing voice fragments inline.
async function mergeMessageBatch(chatId, batch, { prefixText = null, replyToMessage = null, quotedText = null } = {}) {
  const results = await Promise.all(batch.map(transcribeJoinFragment))
  const fragments = results.map(r => r.promptText)
  const transcripts = results.map(r => r.transcript).filter(t => t != null && t.trim())
  const last = batch[batch.length - 1]
  let quoteMessageId = null
  if (transcripts.length) {
    const quoteHtml = buildTranscriptQuoteHtml(transcripts.join('\n\n'))
    if (quoteHtml) quoteMessageId = await sendTranscriptQuote(chatId, quoteHtml, last.message_id, resolveThreadId(last))
  }
  const joinedText = buildJoinedPromptText([prefixText, ...fragments])
  // stale entities/caption_entities offsets would misdirect isBotMentioned against joinedText
  return {
    ...last,
    text: joinedText,
    entities: undefined,
    caption: undefined,
    caption_entities: undefined,
    // attachment fields nulled so extractAttachment(syntheticMsg) itself never sees one directly — mediaGroupMessages below is the only path an attachment travels through
    photo: undefined,
    document: undefined,
    audio: undefined,
    video: undefined,
    voice: undefined,
    mediaGroupMessages: buildJoinAttachmentMediaGroup(batch),
    reply_to_message: replyToMessage,
    quote: quotedText != null ? { text: quotedText } : undefined,
    isSyntheticMerge: true,
    extraBotMessageIds: quoteMessageId != null ? [quoteMessageId] : [],
  }
}

function handleJoinTap(chatId, key, run) {
  const batch = run.pending.splice(0, run.pending.length)
  if (!batch.length) return
  let consumed = consumedByJoin.get(key)
  if (!consumed) {
    consumed = new Set()
    consumedByJoin.set(key, consumed)
  }
  for (const m of batch) consumed.add(m.message_id)

  run.cancel()

  // enqueued synchronously, before transcription, so a message sent right after this tap can't jump ahead of the join in the per-chat queue
  chatQueue
    .enqueue(key, async () => {
      const { replyToMessage, quotedText } = resolveJoinedReplyContext(run, batch[batch.length - 1])
      const syntheticMsg = await mergeMessageBatch(chatId, batch, { prefixText: run.promptText, replyToMessage, quotedText })
      return handleMessage(syntheticMsg)
    })
    .catch(e => log('queued joined handleMessage rejected', e))
}

function enqueueQueuedMessage(key, qKey) {
  chatQueue.enqueue(key, () => runQueuedMessage(key, qKey)).catch(e => log('queued handleMessage rejected', e))
}

function enqueueMessage(key, msg) {
  enqueueQueuedMessage(key, registerQueuedMessage(msg))
}

// Debounces a burst of plain messages (e.g. Telegram's client auto-splitting a long paste) into one Claude turn instead of one per fragment. One buffer per thread, not per sender: a different sender (or Telegram's shared anonymous-admin id, which can't be trusted to mean "the same sender") arriving mid-debounce flushes whatever's pending first, so cross-sender arrival order in a shared thread is never inverted.
const messageBatchBuffers = new Map()
const MESSAGE_BATCH_DEBOUNCE_MS = 2000
// Telegram's fixed "GroupAnonymousBot" id, shared by every admin posting anonymously in a group — never a reliable "same sender" signal
const ANONYMOUS_ADMIN_USER_ID = '1087968824'

function bufferTextMessage(chatId, key, msg) {
  const userId = String(msg.from?.id ?? '')
  const buf = messageBatchBuffers.get(key)
  // the caller already routes Telegram's shared anonymous-admin id away from this function entirely, so only a genuine different sender can still be buffered here
  if (buf && buf.userId !== userId) flushMessageBatch(key)
  let current = messageBatchBuffers.get(key)
  if (!current) {
    current = { chatId, userId, qKeys: [] }
    messageBatchBuffers.set(key, current)
    // a buffered message isn't dispatched until the debounce window elapses, so it must supersede a stale Continue offer right away instead of waiting for that dispatch
    clearPendingContinue(chatId, key).catch(e => log('failed to clear pending continue for a buffered message', e.message))
  }
  current.qKeys.push(registerQueuedMessage(msg))
  clearTimeout(current.timer)
  current.timer = setTimeout(() => flushMessageBatch(key), MESSAGE_BATCH_DEBOUNCE_MS)
}

function flushMessageBatch(key) {
  const buf = messageBatchBuffers.get(key)
  if (!buf) return
  messageBatchBuffers.delete(key)
  clearTimeout(buf.timer)
  if (buf.qKeys.length === 1) {
    enqueueQueuedMessage(key, buf.qKeys[0])
    return
  }
  chatQueue.enqueue(key, () => runQueuedMessageBatch(buf.chatId, key, buf.qKeys)).catch(e => log('queued batched handleMessage rejected', e))
}

// Used when an edit de-authorizes a still-buffered message before the debounce window elapses. Removing the anchor (index 0, the only fragment ever independently authorized without the same-sender-continuation bypass) discards every later fragment too, since their admission was contingent on the anchor remaining legitimate; removing any other fragment just drops that one.
function removeFromMessageBatch(key, qKey) {
  const buf = messageBatchBuffers.get(key)
  if (!buf) return
  const idx = buf.qKeys.indexOf(qKey)
  if (idx === -1) return
  if (idx === 0) {
    for (const siblingQKey of buf.qKeys.slice(1)) {
      const sibling = queuedMessageContent.get(siblingQKey)
      if (sibling) unregisterQueuedMessage(sibling)
    }
    clearTimeout(buf.timer)
    messageBatchBuffers.delete(key)
    return
  }
  buf.qKeys.splice(idx, 1)
  if (buf.qKeys.length === 0) {
    clearTimeout(buf.timer)
    messageBatchBuffers.delete(key)
  }
}

// Resolves each buffered message against its latest edit/deletion state at dequeue time (probed in parallel, same as queuedMessageStillExists), then merges whatever survived into one synthetic turn anchored to the batch's last surviving message.
async function runQueuedMessageBatch(chatId, key, qKeys) {
  const entries = qKeys.map(qKey => ({ qKey, initial: queuedMessageContent.get(qKey) })).filter(e => e.initial)
  const existsResults = await Promise.all(entries.map(e => messageStillExists(chatId, e.initial.message_id)))
  // checked here too, same as runQueuedMessage, in case one of these messages was independently spliced into a Join tap's batch before this flush ran
  const consumed = consumedByJoin.get(key)
  const resolved = []
  entries.forEach(({ qKey, initial }, i) => {
    // re-read after the probe's round-trip, so an edit landing mid-probe isn't lost to the closed registry entry below
    const msg = queuedMessageContent.get(qKey) ?? initial
    unregisterQueuedMessage(msg)
    if (consumed?.delete(msg.message_id)) return
    if (existsResults[i]) resolved.push(msg)
    else log('skipping deleted queued message', key, msg.message_id)
  })
  if (consumed?.size === 0) consumedByJoin.delete(key)
  if (!resolved.length) return
  if (resolved.length === 1) return handleMessage(resolved[0])

  const { replyToMessage, quotedText } = resolveBatchReplyContext(resolved)
  const syntheticMsg = await mergeMessageBatch(chatId, resolved, { replyToMessage, quotedText })
  return handleMessage(syntheticMsg)
}

async function runQueuedMessage(key, qKey) {
  const initial = queuedMessageContent.get(qKey)
  if (!initial) return

  const chatId = String(initial.chat.id)
  // checked only now, at the front of the queue, not at enqueue time when it hasn't had a chance to be deleted yet
  const exists = await queuedMessageStillExists(chatId, initial)
  // re-read after the probe's round-trip, so an edit landing mid-probe isn't lost to the closed registry entry below
  const msg = queuedMessageContent.get(qKey) ?? initial
  unregisterQueuedMessage(msg)

  // checked only now, right before dispatch, since a Join tap runs outside this chat's queue and can land during the await above
  const consumed = consumedByJoin.get(key)
  if (consumed?.delete(msg.message_id)) {
    if (consumed.size === 0) consumedByJoin.delete(key)
    return
  }
  if (!exists) {
    log('skipping deleted queued message', key, msg.message_id)
    return
  }
  return handleMessage(msg)
}

// mirrors cancel/continue/join: chatId is re-derived from the button's own message, not trusted from callback_data
async function handleConfigCallbackQuery(cq, { field, value }) {
  const chatId = String(cq.message?.chat?.id ?? '')
  const key = threadKey(chatId, cq.message)
  if (!isCallbackQueryAuthorized(cq, allowedUserIds, groupsConfig)) {
    await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'not authorized', show_alert: true }).catch(() => {})
    return
  }
  if (!isValidModelConfigValue(field, value)) {
    await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'unknown option' }).catch(() => {})
    return
  }
  if (field === 'auth') {
    const unmet = AUTH_MODE_PREREQUISITES[value]()
    if (unmet) {
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: unmet, show_alert: true }).catch(() => {})
      return
    }
    if (currentAuthMode() === value) {
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'already active' }).catch(() => {})
      return
    }
    saveGlobalAuthMode(authModeFile, value)
    await syncOwnPinThenBroadcastRest(key)
    await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'connection switched' }).catch(() => {})
    return
  }
  state.modelConfig = setModelConfigField(state.modelConfig, key, field, value)
  saveState(state)
  await syncConfigPin(key)
  await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'updated' }).catch(() => {})
}

// Both handlers below are gated on the pin row never rendering for a non-fish provider, but that's a UI omission, not enforcement.
function isFishVoicePickerAvailable() {
  return voiceReplyConfig.provider === 'fish'
}

async function handleFishVoicesPageCallbackQuery(cq, { pageNumber }) {
  if (!isCallbackQueryAuthorized(cq, allowedUserIds, groupsConfig)) {
    await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'not authorized', show_alert: true }).catch(() => {})
    return
  }
  if (!isFishVoicePickerAvailable()) {
    await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'voice picker unavailable', show_alert: true }).catch(() => {})
    return
  }
  const chatId = String(cq.message?.chat?.id ?? '')
  const key = threadKey(chatId, cq.message)
  const threadId = resolveThreadId(cq.message)
  // Captured before the network await below, not after: a concurrent pin resync (e.g. an /auth tap on the same chat) could otherwise recreate the pin under a new message id while this call is in flight, misclassifying a genuine pin tap as a stale one.
  const isPinTap = isConfigPinMessage(key, cq.message?.message_id)
  let voices, hasNext
  try {
    ;({ voices, hasNext } = await fetchFishVoicesPage(pageNumber))
  } catch (e) {
    log('fish voice list fetch failed', e.message)
    await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'failed to load voices', show_alert: true }).catch(() => {})
    return
  }
  const activeVoiceId = resolveActiveFishVoiceId(currentFishVoice(), voiceReplyConfig.voiceId)
  const keyboard = buildFishVoicesKeyboard({ voices, pageNumber, activeVoiceId, hasNext })
  const text = voices.length ? 'Choose a voice:' : 'No voices matched on this page — try Prev/Next.'
  let renderFailed = false
  try {
    if (isPinTap) {
      await tg('sendMessage', { chat_id: chatId, text, reply_markup: keyboard, ...threadIdParam(threadId) })
    } else {
      await tg('editMessageText', { chat_id: chatId, message_id: cq.message?.message_id, text, reply_markup: keyboard })
    }
  } catch (e) {
    log('failed to render fish voice list', key, e.message)
    renderFailed = true
  }
  const answerParams = renderFailed
    ? { callback_query_id: cq.id, text: 'failed to update voice list', show_alert: true }
    : { callback_query_id: cq.id }
  await tg('answerCallbackQuery', answerParams).catch(() => {})
}

// Trusts the tapped id was one this same picker rendered moments ago (same trust model as cancel/continue/join taps elsewhere).
async function handleFishVoicePickCallbackQuery(cq, { id }) {
  if (!isCallbackQueryAuthorized(cq, allowedUserIds, groupsConfig)) {
    await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'not authorized', show_alert: true }).catch(() => {})
    return
  }
  if (!isFishVoicePickerAvailable()) {
    await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'voice picker unavailable', show_alert: true }).catch(() => {})
    return
  }
  const chatId = String(cq.message?.chat?.id ?? '')
  const key = threadKey(chatId, cq.message)
  const title = extractCallbackButtonTitle(cq.message?.reply_markup, cq.data) ?? id
  saveGlobalFishVoice(fishVoiceFile, { id, title })
  const updatedKeyboard = markSelectedFishVoiceButton(cq.message?.reply_markup, id)
  let refreshFailed = false
  await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: cq.message?.message_id, reply_markup: updatedKeyboard }).catch(e => {
    log('failed to refresh fish voice list selection', key, e.message)
    refreshFailed = true
  })
  await syncOwnPinThenBroadcastRest(key)
  const answerText = refreshFailed ? `${title} (saved, but the list didn't refresh)` : title
  await tg('answerCallbackQuery', { callback_query_id: cq.id, text: answerText, show_alert: refreshFailed }).catch(() => {})
}

// cancel/join interrupt the run at chatQueue's head directly; continue starts a new run, so it's queued like any other message
async function handleCallbackQuery(cq) {
  const configParsed = parseConfigCallbackData(cq.data)
  if (configParsed) {
    await handleConfigCallbackQuery(cq, configParsed)
    return
  }

  const fishVoiceParsed = parseFishVoiceCallbackData(cq.data)
  if (fishVoiceParsed) {
    await handleFishVoicePickCallbackQuery(cq, fishVoiceParsed)
    return
  }

  const fishVoicesPageParsed = parseFishVoicesPageCallbackData(cq.data)
  if (fishVoicesPageParsed) {
    await handleFishVoicesPageCallbackQuery(cq, fishVoicesPageParsed)
    return
  }

  const parsed = parseCallbackData(cq.data)
  if (!parsed) {
    const chatId = String(cq.message?.chat?.id ?? '')
    const key = threadKey(chatId, cq.message)
    await handleUnrecognizedCallback(cq, {
      chatId,
      buttonsLoader: loadButtonsModule,
      tg,
      isAuthorized: isCallbackQueryAuthorized(cq, allowedUserIds, groupsConfig),
      enqueueMessage: msg => chatQueue.enqueue(key, () => handleMessage(msg)).catch(e => log('queued button-tap handleMessage rejected', e)),
      log,
    })
    return
  }

  // derived from the button's own message, not the callback_data payload, so a chat can only cancel/continue/join/listen its own run
  const chatId = String(cq.message?.chat?.id ?? '')
  const key = threadKey(chatId, cq.message)
  const threadId = resolveThreadId(cq.message)
  if (!isCallbackQueryAuthorized(cq, allowedUserIds, groupsConfig)) {
    await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'not authorized', show_alert: true }).catch(() => {})
    return
  }

  if (parsed.action === 'listen') {
    const messageId = cq.message?.message_id
    const listenGuardKey = `${chatId}:${messageId}`
    if (listenInFlight.has(listenGuardKey)) {
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'already generating…' }).catch(() => {})
      return
    }
    listenInFlight.add(listenGuardKey)
    await tg('answerCallbackQuery', { callback_query_id: cq.id, text: '🎵 генерация…' }).catch(() => {})
    // queued behind this key's own in-flight turn, so trackBotMessages below always finds that turn's appendTurn record already in place
    chatQueue
      .enqueue(key, async () => {
        try {
          await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }).catch(() => {})
          let statusId = null
          try {
            const sent = await tg('sendMessage', {
              chat_id: chatId,
              text: '🎵 Генерация…',
              reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
              ...threadIdParam(threadId),
            })
            statusId = sent.message_id
            trackBotMessages(key, [statusId], messageId)
          } catch (e) {
            log('listen status message failed', e.message)
            await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: buildListenKeyboard(chatId) }).catch(() => {})
            await tg('sendMessage', {
              chat_id: chatId,
              text: `⚠️ не получилось озвучить: ${e.message}`,
              reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
              ...threadIdParam(threadId),
            }).catch(() => {})
            return
          }
          // vocalizes only the bubble the button is on, not the full turn — a multi-chunk reply's button only ever lives on its last chunk
          const { ok, messageIds, error } = await sendVoiceReply(chatId, cq.message?.text ?? '', messageId, threadId, {
            alreadyPlain: true,
            richMessage: cq.message?.rich_message ?? null,
          })
          if (ok) {
            trackBotMessages(key, messageIds, messageId)
            await tg('deleteMessage', { chat_id: chatId, message_id: statusId }).catch(() => {})
          } else {
            await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: buildListenKeyboard(chatId) }).catch(() => {})
            await tg('editMessageText', { chat_id: chatId, message_id: statusId, text: `⚠️ не получилось озвучить: ${error || 'unknown error'}` }).catch(() => {})
          }
        } finally {
          listenInFlight.delete(listenGuardKey)
        }
      })
      .catch(e => log('queued listen handling rejected', e))
    return
  }

  if (parsed.action === 'back') {
    const messageId = cq.message?.message_id
    const backGuardKey = `${chatId}:${messageId}`
    if (backInFlight.has(backGuardKey)) {
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'already moving…' }).catch(() => {})
      return
    }
    const run = activeRuns.get(key)
    if (!run || run.finished || !run.backOrigin || run.placeholderId !== messageId) {
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'уже поздно — ответ готов или запрос завершён', show_alert: true }).catch(() => {})
      return
    }
    const targetKey = threadId != null ? selectPreviousThreadKey(state.threadActivity, chatId, key) : null
    if (!targetKey) {
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'нет предыдущей темы', show_alert: true }).catch(() => {})
      return
    }
    backInFlight.add(backGuardKey)
    let settleMove
    run.moveOutcome = new Promise(resolve => {
      settleMove = resolve
    })
    const origin = run.backOrigin
    // cancelled before any await, so the run can't finish and post its own reply while the message is being moved
    run.cancel()
    let newMessageId = null
    try {
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: '↩️ переношу…' }).catch(() => {})
      const targetThreadId = parseThreadKey(targetKey).threadId
      try {
        newMessageId = await moveOriginToThread(chatId, origin, targetThreadId)
      } catch (e) {
        log('back move failed', e.message)
        await tg('sendMessage', {
          chat_id: chatId,
          text: `⚠️ не получилось вернуть: ${e.message}`,
          reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
          ...threadIdParam(threadId),
        }).catch(() => {})
      }
      if (newMessageId != null) {
        const moved = buildMovedMessage(origin, newMessageId, targetThreadId)
        chatQueue.enqueue(targetKey, () => handleMessage(moved)).catch(e => log('queued moved handleMessage rejected', e))
      }
    } finally {
      settleMove(newMessageId != null)
      backInFlight.delete(backGuardKey)
    }
    return
  }

  if (parsed.action === 'cancel' || parsed.action === 'join') {
    const run = activeRuns.get(key)
    if (!run || run.finished) {
      await tg('answerCallbackQuery', {
        callback_query_id: cq.id,
        text: parsed.action === 'join' ? 'nothing to join' : 'nothing to cancel',
      }).catch(() => {})
      return
    }
    if (parsed.action === 'join') {
      if (!run.pending.length) {
        await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'nothing to join' }).catch(() => {})
        return
      }
      handleJoinTap(chatId, key, run)
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'joining…' }).catch(() => {})
      return
    }
    run.cancel()
    await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'cancelling…' }).catch(() => {})
    return
  }

  // action === 'continue'
  const pending = state.pendingContinue[key]
  if (!pending) {
    await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'nothing to continue' }).catch(() => {})
    return
  }
  delete state.pendingContinue[key]
  saveState(state)
  await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'continuing…' }).catch(() => {})
  // a still-buffered burst in this thread must flush first to keep arrival order, same as every other path that dispatches outside the debounce
  flushMessageBatch(key)
  chatQueue.enqueue(key, () => handleContinue(chatId, key, threadId, pending)).catch(e => log('queued handleContinue rejected', e))
}

// Telegram never tells us an album's size, so completion is detected via a quiet-period timeout that each new item resets.
const mediaGroupBuffers = new Map()
const MEDIA_GROUP_DEBOUNCE_MS = 1200

// chatId:message_id -> latest payload for a message not yet picked up by its own runQueuedMessage task; see registerQueuedMessage/runQueuedMessage.
const queuedMessageContent = new Map()

function registerQueuedMessage(msg) {
  const chatId = String(msg.chat.id)
  for (const m of mediaGroupMembers(msg)) queuedMessageContent.set(queuedMessageKey(chatId, m.message_id), msg)
  return queuedMessageKey(chatId, msg.message_id)
}

function unregisterQueuedMessage(msg) {
  const chatId = String(msg.chat.id)
  for (const m of mediaGroupMembers(msg)) queuedMessageContent.delete(queuedMessageKey(chatId, m.message_id))
}

// Telegram never pushes a deletion event for ordinary chats, so this inert reaction probe (empty reaction = no visible effect) is the only way to learn a still-queued message is gone.
async function messageStillExists(chatId, messageId) {
  try {
    await tg('setMessageReaction', buildSetMessageReactionParams(chatId, messageId, null))
    return true
  } catch (e) {
    if (isMessageGoneError(e.message)) return false
    log('deletion probe failed, assuming message still exists', messageId, e.message)
    return true
  }
}

// An album survives as long as any one member does — a deleted non-anchor member just degrades to the existing "attachment not found" handling.
async function queuedMessageStillExists(chatId, msg) {
  const results = await Promise.all(mediaGroupMembers(msg).map(m => messageStillExists(chatId, m.message_id)))
  return results.some(Boolean)
}

function flushMediaGroup(bufferKey) {
  const buf = mediaGroupBuffers.get(bufferKey)
  if (!buf) return
  mediaGroupBuffers.delete(bufferKey)
  const messages = buf.messages.sort((a, b) => a.message_id - b.message_id)
  const merged = messages.length > 1 ? mergeMediaGroupMessages(messages) : messages[0]
  const key = threadKey(buf.chatId, merged)
  const qKey = registerQueuedMessage(merged)
  chatQueue.enqueue(key, () => runQueuedMessage(key, qKey)).catch(e => log('queued handleMessage rejected', e))
}

function bufferMediaGroupMessage(chatId, msg) {
  const bufferKey = buildMediaGroupBufferKey(chatId, msg.media_group_id)
  let buf = mediaGroupBuffers.get(bufferKey)
  if (!buf) {
    buf = { chatId, messages: [] }
    mediaGroupBuffers.set(bufferKey, buf)
  }
  buf.messages.push(msg)
  clearTimeout(buf.timer)
  buf.timer = setTimeout(() => flushMediaGroup(bufferKey), MEDIA_GROUP_DEBOUNCE_MS)
}

async function poll() {
  try {
    botIdentity = buildBotIdentity(await tg('getMe', {}))
  } catch (e) {
    log('getMe failed, group mention-gating will not resolve @mentions or reply-to-bot', e.message)
  }
  for (const { method, params } of buildBotMenuCalls()) {
    try {
      await tg(method, params)
    } catch (e) {
      log(`${method} failed, the bot menu may be stale`, e.message)
    }
  }
  log('bridge started, cwd=', cwd, 'offset=', state.offset, 'bot=', botIdentity.username)
  await reportStartupCause()
  for (;;) {
    try {
      const updates = await tg(
        'getUpdates',
        { offset: state.offset, timeout: GET_UPDATES_POLL_TIMEOUT_S, allowed_updates: TELEGRAM_ALLOWED_UPDATES },
        { timeoutMs: GET_UPDATES_FETCH_TIMEOUT_MS }
      )
      for (const u of updates) {
        state.offset = u.update_id + 1
        saveState(state)
        if (u.message) {
          const chatId = String(u.message.chat.id)
          const key = threadKey(chatId, u.message)
          if (u.message.media_group_id) {
            // an album is its own grouping mechanism, independent of the text-batch debounce below — but a burst already buffered for this thread must still go out first
            flushMessageBatch(key)
            bufferMediaGroupMessage(chatId, u.message)
          } else {
            const activeRun = activeRuns.get(key)
            if (activeRun && u.message.reply_to_message && parseRewindCommand(u.message.text ?? u.message.caption, botIdentity.username) && isAuthorizedMessage(u.message)) activeRun.cancel()
            const userId = String(u.message.from?.id ?? '')
            // a fragment continuing an already-buffering burst from this same sender needs no mention of its own — the burst it belongs to already proved it's directed at the bot
            const isSameSenderContinuation = !activeRun && messageBatchBuffers.get(key)?.userId === userId
            const isJoinableAuthored =
              isAuthorizedMessage(u.message, { bypassMention: isSameSenderContinuation }) && isJoinableMessage(u.message, botIdentity.username)
            if (!activeRun && isJoinableAuthored && userId !== ANONYMOUS_ADMIN_USER_ID) {
              bufferTextMessage(chatId, key, u.message)
            } else {
              // everything else dispatches outside the debounce, so any burst already buffered for this thread must flush first to keep arrival order
              flushMessageBatch(key)
              if (activeRun && isJoinableAuthored) {
                addPendingJoinMessage(chatId, key, activeRun, u.message).catch(e => log('failed to track pending join message', e.message))
              }
              enqueueMessage(key, u.message)
            }
          }
        } else if (u.edited_message) {
          const chatId = String(u.edited_message.chat.id)
          const key = threadKey(chatId, u.edited_message)
          const bufferKey = u.edited_message.media_group_id ? buildMediaGroupBufferKey(chatId, u.edited_message.media_group_id) : null
          const buffered = bufferKey ? mediaGroupBuffers.get(bufferKey) : null
          const bufferedIndex = buffered ? findBufferedMessageIndex(buffered.messages, u.edited_message.message_id) : -1
          if (bufferedIndex !== -1) {
            // album hasn't flushed yet — patch the buffered copy in place instead of racing the pending flush with a separate handleEditedMessage run on just this one photo
            buffered.messages[bufferedIndex] = u.edited_message
            continue
          }
          const qKey = queuedMessageKey(chatId, u.edited_message.message_id)
          const priorQueued = queuedMessageContent.get(qKey)
          // rebuilt before the authorization check below, since a required mention can live on any album member's caption, not just the edited one (mirrors handleEditedMessage's own ordering)
          const members = priorQueued ? mediaGroupMembers(priorQueued) : []
          const updated = members.length > 1 ? rebuildEditedMediaGroupMessage(members, u.edited_message) : u.edited_message
          // already spliced into a Join tap's own batch (consumedByJoin), so patching the registry here would be a silent no-op — fall through to the cancel/rewind path below for honest feedback instead
          const alreadyJoined = consumedByJoin.get(key)?.has(u.edited_message.message_id)
          // a non-anchor fragment of a still-buffering batch was only ever authorized via the same-sender-continuation bypass (poll()'s isSameSenderContinuation), so its re-check here must use the same bypass or this edit would wrongly evict it
          const batchIdx = messageBatchBuffers.get(key)?.qKeys.indexOf(qKey) ?? -1
          const stillQueued = Boolean(priorQueued) && !alreadyJoined && isAuthorizedMessage(updated, { bypassMention: batchIdx > 0 })
          if (stillQueued) {
            registerQueuedMessage(updated)
            // also still sitting in another run's Join batch until that Join tap consumes it, so patch that copy too
            const pending = activeRuns.get(key)?.pending
            const pendingIndex = pending?.findIndex(m => mediaGroupMembers(m).some(x => x.message_id === u.edited_message.message_id))
            if (pendingIndex != null && pendingIndex !== -1) pending[pendingIndex] = updated
          } else {
            // an edit that de-authorizes a message (e.g. a required @mention removed) must drop it from wherever it's still waiting, or a stale pre-edit copy would surface once that wait ends
            if (priorQueued) {
              unregisterQueuedMessage(priorQueued)
              removeFromMessageBatch(key, qKey)
            }
            // best-effort early stop only — an unauthorized/unmentioned editor must not be able to kill another user's run sharing this chat-scoped key
            if (isAuthorizedMessage(u.edited_message)) activeRuns.get(key)?.cancel()
            chatQueue
              .enqueue(key, () => handleEditedMessage(u.edited_message))
              .catch(e => log('queued handleEditedMessage rejected', e))
          }
        } else if (u.callback_query) {
          handleCallbackQuery(u.callback_query).catch(e => log('callback query handling rejected', e))
        } else {
          // catches update kinds already in TELEGRAM_ALLOWED_UPDATES but with no handler here yet — a not-allow-listed kind is never delivered at all, so this can't catch that case.
          const extraKeys = Object.keys(u).filter(k => k !== 'update_id')
          if (extraKeys.length) {
            log(
              'received an update kind with no handler',
              u.update_id,
              extraKeys.map(k => `${k}:${JSON.stringify(u[k]).slice(0, 2000)}`).join(' ')
            )
          }
        }
      }
    } catch (e) {
      log('poll error', e)
      await new Promise(r => setTimeout(r, 3000))
    }
  }
}

// Job logs are deliberately pruned only here (tied to their own finished record aging out), never by the generic mtime-based sweep below, since a quiet-but-still-running job's log would otherwise get deleted out from under it.
function pruneOldJobRecords() {
  const cutoff = Date.now() - RETENTION_SWEEP_MAX_AGE_MS
  let changed = false
  for (const [jobId, record] of Object.entries(state.jobs)) {
    if (!isJobActive(record) && record.reported && record.finishedAt != null && record.finishedAt < cutoff) {
      delete state.jobs[jobId]
      rmSync(record.logPath, { force: true })
      changed = true
    }
  }
  if (changed) saveState(state)
}

function sweepStateDirectories() {
  const retentionDays = config.retentionDays ?? 14
  const namespacedDirs = [inboxDir, tmpDir, outboxDir, rewindBackupDir]
  for (const dir of namespacedDirs) {
    const { removed } = sweepOldFiles(dir, RETENTION_SWEEP_MAX_AGE_MS)
    if (removed.length) log('retention sweep removed', removed.length, `file(s) older than ${retentionDays}d from`, dir)
  }
  // Shallow only: cleans up pre-migration flat files at the shared parent without touching a sibling bot's own subtree.
  for (const dir of namespacedDirs.map(d => path.dirname(d))) {
    const { removed } = sweepOldFiles(dir, RETENTION_SWEEP_MAX_AGE_MS, undefined, { recurse: false })
    if (removed.length) log('retention sweep removed', removed.length, `legacy flat file(s) older than ${retentionDays}d from`, dir)
  }
  pruneOldJobRecords()
}

// One-time: seeds the new global file from old per-chat state.authMode data (existsSync is just a fast-path skip, not the race guard).
function migrateLegacyAuthModeIfNeeded() {
  if (existsSync(authModeFile)) return
  const mode = deriveLegacyAuthMode(collectLegacyAuthModeValues(stateDir))
  if (seedGlobalAuthModeIfMissing(authModeFile, mode)) log('migrated legacy per-chat auth mode to global:', mode)
}

process.on('unhandledRejection', e => log('unhandled rejection', e))

// A marker file exists while the bridge runs and is removed on a clean SIGTERM/SIGINT. If it is still there at start, the last run
// was killed (jetsam / crash / kill -9): say so in the log with memory info, and tell the chats that were active just before.
const aliveMarkerFile = path.join(stateDir, `${path.basename(stateFile, '.json')}.alive`)
function removeAliveMarker() {
  try { unlinkSync(aliveMarkerFile) } catch {}
}
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { removeAliveMarker(); process.exit(0) })
}
async function reportStartupCause() {
  const unclean = existsSync(aliveMarkerFile)
  let lastAlive = null
  if (unclean) { try { lastAlive = Number(readFileSync(aliveMarkerFile, 'utf8')) || null } catch {} }
  writeFileSync(aliveMarkerFile, String(Date.now()))
  setInterval(() => { try { writeFileSync(aliveMarkerFile, String(Date.now())) } catch {} }, 60_000).unref()
  log(`start cause: ${unclean ? 'UNCLEAN (previous run was killed)' : 'clean'}, free mem ${Math.round(freemem() / 1048576)} MB of ${Math.round(totalmem() / 1048576)} MB`)
  if (!unclean || !lastAlive) return
  for (const [key, ts] of Object.entries(state.threadActivity ?? {})) {
    if (!isThreadKeyAuthorized(key) || !(lastAlive - ts < 15 * 60_000) || Date.now() - lastAlive > 60 * 60_000) continue
    const { chatId, threadId } = parseThreadKey(key)
    try {
      await sendReply(chatId, 'Мост был перезапущен системой (аварийно). Если ответ на ваше последнее сообщение не пришёл, повторите его.', undefined, undefined, threadId)
    } catch (e) { log('restart notice failed', key, e.message) }
  }
}
migrateLegacyAuthModeIfNeeded()
sweepStateDirectories()
setInterval(sweepStateDirectories, RETENTION_SWEEP_INTERVAL_MS)
reconcileJobsOnBootAndReport()
sweepJobs().catch(e => log('sweepJobs failed', e.message))
setInterval(() => sweepJobs().catch(e => log('sweepJobs failed', e.message)), JOB_SWEEP_INTERVAL_MS)
poll()
