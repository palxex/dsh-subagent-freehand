/**
 * One-shot FreeHand child lifecycle: spawn the installed `freehand` CLI with a
 * JSON event stream, publish after the run process exists, map only a strict
 * successful terminal result to completion, and dispose to whole-range
 * quiescence.
 *
 * @module @dsh-subagent-freehand/run
 */

import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  settleRunResult,
  subprocessRunHandle,
} from '@deepseek-ai/dsh-subagent'
import {
  classifyResultEvent,
  isResultEvent,
  parseFreehandEvent,
} from './wire.js'

/** Default POSIX grace between subprocess termination tiers. */
export const DEFAULT_DISPOSE_GRACE_MS = 3_000

/** Default path of the FreeHand CLI entry. */
export const DEFAULT_FREEHAND_EXECUTABLE = '/home/palxex/gst/magpie-work/.venv/bin/freehand'



function failureDiagnostic(facts) {
  const fields = [
    'product: FreeHand',
    `stage: ${facts.stage}`,
    `category: ${facts.category}`,
  ]
  const exitCode = facts.outcome?.exitCode
  if (exitCode !== null && exitCode !== undefined) {
    fields.push(`exit code: ${exitCode}`)
  }
  const signal = facts.outcome?.signal
  if (signal !== null && signal !== undefined) {
    fields.push(`signal: ${signal}`)
  }
  return `Product subagent failure (${fields.join('; ')})`
}

class FreehandFailure extends Error {
  constructor(facts, cause) {
    super(
      `subagent-freehand: ${failureDiagnostic(facts)}`,
      cause === undefined ? undefined : { cause },
    )
    this.name = 'FreehandFailure'
  }
}

/**
 * Map a terminal result's classification onto failure facts when it is not a
 * completion.
 * @param category - category carried by classifyResultEvent.
 * @returns failure category for typed facts; undefined for a completion.
 */
export function freehandStartupFailure(cause) {
  return new FreehandFailure({
    stage: 'spawn',
    category: 'unknown',
  }, cause)
}

/** Fully resolved inputs for one FreeHand CLI run. */
export 

function thrown(value) {
  /* v8 ignore next -- the subprocess seam rejects with Error. */
  return value instanceof Error ? value : new Error(String(value))
}

/**
 * Validate and preserve the one-shot task before crossing the process boundary.
 * @param prompt - task content accepted from the shared subagent service.
 * @returns the exact text block sequence, joined as one task.
 */
export function textTask(prompt) {
  if (prompt.length === 0) {
    throw new Error('subagent-freehand: the one-shot task must contain only text blocks')
  }
  const texts = []
  for (const block of prompt) {
    if (block.type !== 'text') {
      throw new Error('subagent-freehand: the one-shot task must contain only text blocks')
    }
    texts.push(block.text)
  }
  if (texts.every(text => text.trim().length === 0)) {
    throw new Error('subagent-freehand: the one-shot task must not be empty')
  }
  return texts.join('')
}

/**
 * Build the fixed FreeHand one-shot argument vector, independent of PATH.
 * @param spec - executable and optional model selection.
 * @param task - the one-shot task text.
 * @returns the complete argv the child is spawned with.
 */
export function freehandArgv(spec, task) {
  const argv = [spec.executable, '--json', '-p', task]
  if (spec.model === undefined) return argv
  return [...argv, '--model', spec.model]
}

/** State one run accumulates from the FreeHand JSON event stream. */


function makeStreamState() {
  return {
    receivedResult: false,
    terminalStopReason: undefined,
    terminalCategory: undefined,
    finalSummary: undefined,
    turnCount: 0,
    toolEventCount: 0,
  }
}

/**
 * Consume one line of the FreeHand JSON event stream, updating run state.
 * @param line - one decoded stdout line without its newline.
 * @param state - mutable run state for this run.
 * @returns the collected model-visible text of a successful terminal result,
 * or undefined while the run continues.
 */
export function consumeFreehandLine(line, state) {
  const event = parseFreehandEvent(line)
  if (event === undefined) return undefined
  switch (event.type) {
    case 'result': {
      state.receivedResult = true
      const { stopReason, category } = classifyResultEvent(event)
      state.terminalStopReason = stopReason
      state.terminalCategory = category
      state.finalSummary = typeof event.summary === 'string'
        ? event.summary
        : undefined
      if (stopReason === 'completed') {
        return state.finalSummary ?? ''
      }
      return undefined
    }
    case 'model_call':
      state.turnCount += 1
      return undefined
    case 'tool_start':
    case 'tool_end':
      state.toolEventCount += 1
      return undefined
    default:
      return undefined
  }
}

/**
 * Read the complete FreeHand stdout stream and settle the terminal outcome.
 * @param stream - the child's piped stdout.
 * @param state - mutable run state shared with failure classification.
 * @returns the shared result for a strict completion; a typed failure otherwise.
 */
export async function consumeFreehandStream(stream, state) {
  const decoder = new TextDecoder()
  let buffered = ''
  let answer
  for await (const chunk of stream) {
    const text = typeof chunk === 'string'
      ? chunk
      : decoder.decode(chunk, { stream: true })
    buffered += text
    let newlineIndex = buffered.indexOf('\n')
    while (newlineIndex !== -1) {
      const line = buffered.slice(0, newlineIndex)
      buffered = buffered.slice(newlineIndex + 1)
      answer = consumeFreehandLine(line, state) ?? answer
      if (answer !== undefined) {
        return {
          output: answer.length === 0
            ? []
            : [{ type: 'text', text: answer }],
          stopReason: 'completed',
        }
      }
      newlineIndex = buffered.indexOf('\n')
    }
  }
  const tail = decoder.decode()
  if (tail.length > 0) buffered += tail
  if (buffered.trim().length > 0) {
    answer = consumeFreehandLine(buffered, state) ?? answer
    if (answer !== undefined) {
      return {
        output: answer.length === 0
          ? []
          : [{ type: 'text', text: answer }],
        stopReason: 'completed',
      }
    }
  }
  if (!state.receivedResult) {
    throw new FreehandFailure({
      stage: 'run',
      category: 'invalid-result',
    })
  }
  const category = state.terminalCategory ?? 'unknown'
  throw new FreehandFailure({
    stage: 'run',
    category,
  })
}

/**
 * Terminate the managed range and wait for the subprocess owner to prove it
 * is quiescent.
 * @param child - shared-service handle that owns the managed range.
 */
export async function disposeFreehandChild(child) {
  let outcome
  void child.done.then(
    (value) => { outcome = value },
    () => {},
  )
  try {
    child.terminate()
  } catch (error) {
    await child.done.catch(() => {})
    throw new FreehandFailure({
      stage: 'teardown',
      category: 'unknown',
      outcome,
    }, thrown(error))
  }
  try {
    await child.waitForExit()
  } catch (error) {
    throw new FreehandFailure({
      stage: 'teardown',
      category: 'unknown',
      outcome,
    }, thrown(error))
  }
  await child.done.catch(() => {})
}

/**
 * Spawn the FreeHand one-shot run and publish it as a shared subagent run.
 * @param request - resolved shared subagent request.
 * @param spec - executable, workspace, environment, and process policy.
 * @returns the published run after the child process exists.
 */
export async function startFreehandRun(request, spec) {
  const prompt = textTask(request.prompt)
  if (request.signal.aborted) {
    throw new Error('subagent-freehand: request was aborted before CLI startup')
  }

  let child
  try {
    child = spec.spawn({
      argv: freehandArgv(spec, prompt),
      cwd: spec.cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: spec.disposeGraceMs,
      env: spec.env,
    })
  } catch (error) {
    throw freehandStartupFailure(thrown(error))
  }

  // Stderr is an observation sink, never a run authority.
  const onStderr = (chunk) => {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    try {
      // Synchronous fd forwarding preserves byte order without owning a
      // backpressure queue. A slow host sink can block this event-loop turn.
      writeFileSync(process.stderr.fd, bytes)
    } catch {
      // Host stderr is an observation sink, not a child-run failure authority.
    }
  }
  const onStderrError = () => {}
  child.stderr?.on('data', onStderr)
  child.stderr?.on('error', onStderrError)
  const disposeProcess = async () => {
    try {
      await disposeFreehandChild(child)
      // Let stderr already queued by the process close reach the Host before
      // its forwarding listeners are detached.
      await new Promise((resolve) => { setImmediate(resolve) })
    } finally {
      child.stderr?.off('data', onStderr)
      child.stderr?.off('error', onStderrError)
    }
  }

  let processFailureFacts
  const processFailure = child.done.then(
    (outcome) => {
      processFailureFacts = {
        stage: 'process',
        category: 'process',
        outcome,
      }
      throw new FreehandFailure(processFailureFacts)
    },
    (error) => {
      processFailureFacts = {
        stage: 'process',
        category: 'unknown',
      }
      throw new FreehandFailure(processFailureFacts, thrown(error))
    },
  )
  // A normal post-result dispose also closes the process. Keep its expected
  // late rejection observed when the terminal result settles first.
  processFailure.catch(() => {})

  const runAbort = new AbortController()
  const requestCancel = () => {
    if (runAbort.signal.aborted) return
    runAbort.abort(new Error('subagent-freehand: run cancelled locally'))
  }
  const onAbort = () => { requestCancel() }
  request.signal.addEventListener('abort', onAbort, { once: true })

  const state = makeStreamState()
  let diagnostic

  const result = settleRunResult({
    attempt: async () => {
      try {
        return await Promise.race([
          consumeFreehandStream(child.stdout, state),
          processFailure,
        ])
      } catch (error) {
        await new Promise((resolve) => { setImmediate(resolve) })
        if (error instanceof FreehandFailure) {
          throw error
        }
        throw new FreehandFailure({
          stage: 'run',
          category: 'unknown',
          outcome: processFailureFacts?.outcome,
        }, thrown(error))
      }
    },
    collectOutput: () => [],
    collectDiagnostic: () => diagnostic,
    cancelled: () => runAbort.signal.aborted,
    onError: spec.onError,
    signal: request.signal,
    onAbort,
  })

  return subprocessRunHandle({
    id: brandString(randomUUID()),
    result,
    signal: request.signal,
    onAbort,
    requestCancel,
    teardown: disposeProcess,
  })
}