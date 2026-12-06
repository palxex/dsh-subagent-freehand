/**
 * Live lifecycle check: spawn the real freehand CLI through the provider's
 * own spawn spec + stream consumption, against the live magpie gateway.
 *
 * Run: node test/live-run.mjs   (needs freehand on the default path)
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { startFreehandRun } from '../lib/run.js'

const spec = {
  cwd: '/tmp',
  executable: '/home/palxex/gst/magpie-work/.venv/bin/freehand',
  env: { MAGPIE_GATEWAY_KEY: 'magpie' },
  disposeGraceMs: 3000,
  spawn: (spawnSpec) => {
    // Minimal SubprocessHandle projection over one real child process.
    const child = spawn(spawnSpec.argv[0], spawnSpec.argv.slice(1), {
      cwd: spawnSpec.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...spawnSpec.env },
    })
    child.stderr.on('data', (d) => process.stderr.write('[child stderr] ' + d))
    return {
      stdout: child.stdout,
      stderr: child.stderr,
      done: new Promise((resolve, reject) => {
        child.on('exit', (code, signal) =>
          (code === 0 && signal === null)
            ? resolve({ exitCode: code, signal })
            : resolve({ exitCode: code, signal }))
        child.on('error', reject)
      }),
      terminate() { child.kill('SIGTERM'); return true },
      waitForExit() {
        return new Promise((resolve) => child.on('exit', (c, s) => resolve({ exitCode: c, signal: s })))
      },
    }
  },
}

const request = {
  prompt: [{ type: 'text', text: 'Reply with exactly: LIVE-OK' }],
  cwd: '/tmp',
  signal: new AbortController().signal,
}

console.log('spawning freehand...', { argv: [spec.executable, '--json', '-p', request.prompt[0].text] })
const run = await startFreehandRun(request, spec)
const result = await run.result
console.log('\n--- 结果 ---')
console.log('stopReason:', result.stopReason)
console.log('output:', JSON.stringify(result.output))

assert.equal(result.stopReason, 'completed', '必须是 completed')
const text = result.output.map(b => b.text ?? '').join('')
assert.match(text, /LIVE-OK/, '必须包含 LIVE-OK')
await run.dispose?.()
console.log('\nLIVE RUN PASS')