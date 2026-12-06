/**
 * FreeHand's one JSON event per line, on stdout, for `freehand -p --json`.
 *
 * The vocabulary is fixed by src/freehand/ui.py's JsonEvents in the FreeHand
 * CLI: the stream deltas carry `type: text|reasoning`, tool activity carries
 * `tool_start|tool_end`, and the terminal event is always `result` with a
 * `status` and its `summary`. Everything else the emitter emits (retry,
 * transport_fallback, compaction_start, compaction, compaction_failed,
 * context_edit, model_call) is diagnostic traffic that never completes a run.
 */
const EVENT_SCHEMA = 1

/**
 * Command kinds FreeHand's one-shot run exposes.
 * @typedef {'session'|'model_call'|'text'|'reasoning'|'tool_start'|'tool_end'|
 *   'context_edit'|'retry'|'transport_fallback'|'compaction_start'|'compaction'|
 *   'compaction_failed'|'result'} FreehandEventType
 */

/** Terminal statuses FreeHand reports in a `result` event. */
const RESULT_STATUSES = new Set([
  'done',
  'replied',
  'error',
  'stopped_usage_limit',
  'interrupted',
])

/** Statuses that complete a run successfully. */
const SUCCESS_STATUSES = new Set(['done', 'replied'])

/** Statuses that stopped the run early and belong in a diagnostic. */
const LIMIT_STATUSES = new Set(['stopped_usage_limit'])

/**
 * Parse one stdout line from a FreeHand JSON event stream.
 * @param line - one decoded stdout line without its newline.
 * @returns the parsed event for a non-empty JSON object line; undefined for
 * blank lines and malformed JSON, which carry no run facts.
 */
export function parseFreehandEvent(line) {
  const trimmed = line.trim()
  if (trimmed.length === 0) return undefined
  let parsed
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  return parsed
}

/**
 * Whether one parsed event is the terminal `result`.
 * @param event - a parsed FreeHand event.
 * @returns true only for the terminal event.
 */
export function isResultEvent(event) {
  return event.type === 'result'
}

/**
 * Classify a terminal `result` event into a shared subagent stop reason.
 * @param event - the parsed terminal event.
 * @returns the stop reason and, for non-completed outcomes, the failure
 * category carried into the run diagnostic.
 */
export function classifyResultEvent(event) {
  const status = typeof event.status === 'string' ? event.status : ''
  if (SUCCESS_STATUSES.has(status)) {
    return { stopReason: 'completed', category: undefined }
  }
  if (LIMIT_STATUSES.has(status)) {
    return { stopReason: 'error', category: 'limit' }
  }
  return { stopReason: 'error', category: status === 'error' ? 'product-error' : 'unknown' }
}