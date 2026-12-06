/**
 * Profile-named FreeHand one-shot subagent provider. Every accepted run
 * spawns the installed `freehand` CLI in the delegating Session's workspace
 * under the shared subprocess owner, and maps only FreeHand's strict
 * successful terminal result to completion.
 *
 * @module dsh-subagent-freehand
 */

import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import {
  assertPositiveFinite,
  NO_START_CAPABILITIES,
  assertUsableCwd,
} from '@deepseek-ai/dsh-subagent'
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_DISPOSE_GRACE_MS,
  DEFAULT_FREEHAND_EXECUTABLE,
  freehandStartupFailure,
  startFreehandRun,
} from './run.js'

export const name = 'subagent-freehand'
export const inject = ['subagents', 'subprocess']

const DEFAULT_PROVIDER_NAME = 'freehand'

/**
 * Deployment-owned model, executable, environment, and process-release settings.
 */
export const Config = z.object({
  /** Provider name on `ctx.subagents` (default `freehand`). */
  providerName: z.string().min(1).default(DEFAULT_PROVIDER_NAME),
  /** Absolute path of the installed `freehand` CLI entry. */
  executable: z.string().min(1).default(DEFAULT_FREEHAND_EXECUTABLE),
  /** Native FreeHand model forwarded to `--model`; omitted to preserve FreeHand config. */
  model: z.string().min(1),
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env: z.dict(z.string()).default({}),
  /** Grace in milliseconds between managed-range termination tiers. */
  disposeGraceMs: z.number().default(DEFAULT_DISPOSE_GRACE_MS),
})

class FreehandProvider {
  capabilities = NO_START_CAPABILITIES
  inheritsParentContext = false

  constructor(name, ctx, config) {
    this.name = name
    this.ctx = ctx
    this.config = config
  }

  async start(request) {
    let cwd
    try {
      cwd = assertUsableCwd('subagent-freehand', 'child cwd', request.cwd)
    } catch (error) {
      if (request.signal.aborted) {
        throw new Error(
          'subagent-freehand: request was aborted before CLI startup',
        )
      }
      const failure = freehandStartupFailure(error)
      this.ctx.logger.warn(
        `subagent-freehand "${this.name}": child start failed: %o`,
        failure,
      )
      throw failure
    }
    const spec = {
      cwd,
      executable: this.config.executable,
      ...this.config.model === undefined ? {} : { model: this.config.model },
      env: this.config.env,
      disposeGraceMs: this.config.disposeGraceMs,
      spawn: (spawnSpec) => this.ctx.subprocess.spawn(spawnSpec),
      onError: (error, stopReason) => {
        this.ctx.logger.warn(
          `subagent-freehand "${this.name}": child run failed (${stopReason}): %o`,
          error,
        )
      },
    }
    return startFreehandRun(request, spec)
  }
}

/**
 * Register one Profile-named FreeHand provider.
 * @param ctx - context carrying shared subagent and subprocess services.
 * @param config - executable, registry name, optional model, child environment,
 * and disposal grace.
 */
export function apply(ctx, config) {
  const resolved = {
    providerName: config.providerName ?? DEFAULT_PROVIDER_NAME,
    executable: config.executable ?? DEFAULT_FREEHAND_EXECUTABLE,
    ...config.model === undefined ? {} : { model: config.model },
    env: config.env ?? {},
    disposeGraceMs: config.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS,
  }
  assertPositiveFinite(
    'subagent-freehand',
    'disposeGraceMs',
    resolved.disposeGraceMs,
  )
  if (resolved.disposeGraceMs > MAX_TIMER_DELAY_MS) {
    throw new Error(
      `subagent-freehand: disposeGraceMs must be no greater than ${MAX_TIMER_DELAY_MS}`,
    )
  }
  ctx.subagents.registerProvider(new FreehandProvider(
    resolved.providerName,
    ctx,
    resolved,
  ))
}