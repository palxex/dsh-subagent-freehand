/**
 * Offline tests for the FreeHand subagent provider: a fake subprocess seam
 * replays the CLI's JSON event stream without spawning a real process.
 *
 * Run: node --test test/
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import {
  classifyResultEvent,
  isResultEvent,
  parseFreehandEvent,
} from '../lib/wire.js'
import {
  consumeFreehandLine,
  consumeFreehandStream,
  freehandArgv,
  textTask,
} from '../lib/run.js'

/** Emit `lines` as stdout data, then end the stream. */
function scriptedStream(lines) {
  const stdout = new PassThrough()
  setImmediate(() => {
    for (const line of lines) stdout.write(line + '\n')
    stdout.end()
  })
  return stdout
}

/** Minimal SubprocessHandle stand-in that only run.js's happy path touches. */
function fakeChild(lines) {
  const stdout = scriptedStream(lines)
  const stderr = new PassThrough()
  const handle = {
    stdout,
    stderr,
    done: Promise.resolve({ exitCode: 0, signal: null }),
    terminated: false,
    terminate() { this.terminated = true; return true },
    waitForExit() { return Promise.resolve({ exitCode: 0, signal: null }) },
  }
  return handle
}

function newState() {
  return {
    receivedResult: false,
    terminalStopReason: undefined,
    terminalCategory: undefined,
    finalSummary: undefined,
    turnCount: 0,
    toolEventCount: 0,
  }
}

test('parseFreehandEvent accepts JSON lines and rejects junk', () => {
  assert.equal(parseFreehandEvent('{"type":"text","delta":"hi"}').delta, 'hi')
  assert.equal(parseFreehandEvent(''), undefined)
  assert.equal(parseFreehandEvent('not json'), undefined)
  assert.equal(parseFreehandEvent('42'), undefined)
})

test('classifyResultEvent maps FreeHand statuses', () => {
  assert.deepEqual(
    classifyResultEvent({ status: 'done' }),
    { stopReason: 'completed', category: undefined },
  )
  assert.deepEqual(
    classifyResultEvent({ status: 'replied' }),
    { stopReason: 'completed', category: undefined },
  )
  assert.equal(
    classifyResultEvent({ status: 'error' }).stopReason,
    'error',
  )
  assert.equal(
    classifyResultEvent({ status: 'stopped_usage_limit' }).category,
    'limit',
  )
  assert.equal(
    classifyResultEvent({ status: 'mystery' }).category,
    'unknown',
  )
})

test('textTask joins text blocks and rejects others', () => {
  assert.equal(
    textTask([{ type: 'text', text: 'do ' }, { type: 'text', text: 'it' }]),
    'do it',
  )
  assert.throws(
    () => textTask([{ type: 'image', image_url: 'x' }]),
    /must contain only text blocks/,
  )
  assert.throws(
    () => textTask([]),
    /must contain only text blocks/,
  )
  assert.throws(
    () => textTask([{ type: 'text', text: '   ' }]),
    /must not be empty/,
  )
})

test('freehandArgv carries --json -p and an optional model', () => {
  const base = { executable: '/usr/bin/freehand' }
  assert.deepEqual(
    freehandArgv(base, 'task'),
    ['/usr/bin/freehand', '--json', '-p', 'task'],
  )
  assert.deepEqual(
    freehandArgv({ ...base, model: 'm1' }, 'task'),
    ['/usr/bin/freehand', '--json', '-p', 'task', '--model', 'm1'],
  )
})

test('consumeFreehandLine tracks turns and tools', () => {
  const state = newState()
  assert.equal(consumeFreehandLine('{"type":"model_call","turn":1}', state), undefined)
  assert.equal(state.turnCount, 1)
  assert.equal(consumeFreehandLine('{"type":"tool_start","name":"bash"}', state), undefined)
  assert.equal(state.toolEventCount, 1)
  // Non-terminal events never complete a run.
  assert.equal(consumeFreehandLine('{"type":"text","delta":"partial"}', state), undefined)
  assert.equal(state.receivedResult, false)
})

test('consumeFreehandStream returns the terminal summary', async () => {
  const lines = [
    '{"type":"session","schema":1,"id":"s1"}',
    '{"type":"model_call","turn":1}',
    '{"type":"text","delta":"the answer"}',
    '{"type":"result","status":"done","summary":"the answer","session":"/tmp/s1"}',
  ]
  const state = newState()
  const result = await consumeFreehandStream(scriptedStream(lines), state)
  assert.equal(result.stopReason, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'the answer' }])
  assert.equal(state.turnCount, 1)
})

test('consumeFreehandStream rejects a stream without a terminal result', async () => {
  const lines = [
    '{"type":"session","schema":1,"id":"s1"}',
    '{"type":"text","delta":"partial answer"}',
  ]
  await assert.rejects(
    consumeFreehandStream(scriptedStream(lines), newState()),
    /invalid-result/,
  )
})

test('consumeFreehandStream rejects a terminal failure with its category', async () => {
  const lines = [
    '{"type":"result","status":"error","summary":"boom","session":"/tmp/s1"}',
  ]
  await assert.rejects(
    consumeFreehandStream(scriptedStream(lines), newState()),
    /product-error/,
  )
})

test('consumeFreehandStream carries an empty result as no output', async () => {
  const lines = [
    '{"type":"result","status":"done","summary":"","session":"/tmp/s1"}',
  ]
  const result = await consumeFreehandStream(scriptedStream(lines), newState())
  assert.deepEqual(result.output, [])
  assert.equal(result.stopReason, 'completed')
})

test('isResultEvent only matches the terminal event', () => {
  assert.equal(isResultEvent({ type: 'result' }), true)
  assert.equal(isResultEvent({ type: 'tool_end' }), false)
})