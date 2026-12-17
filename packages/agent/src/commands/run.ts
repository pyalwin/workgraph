import { spawn } from 'node:child_process';
import { hostname, platform } from 'node:os';
import { readConfig } from '../config.js';
import { apiFetch } from '../client.js';
import { ApiError } from '../client.js';
import { EventSink } from '../sink.js';
import { dispatch } from '../dispatcher.js';
import { registerAllHandlers } from '../handlers/index.js';
import { AGENT_VERSION } from '../version.js';
import type { Job, AgentConfig } from '../types.js';

export async function runCommand(): Promise<void> {
  // Register all custom job handlers before claiming work.
  registerAllHandlers();

  const config = await readConfig();
  if (!config) {
    console.error('Not paired. Run `workgraph login` first.');
    process.exit(1);
  }

  console.log(`Starting Workgraph agent (${config.agent_id}) → ${config.base_url}`);

  let running = true;

  // Graceful shutdown: set flag and let in-flight work drain naturally.
  process.on('SIGINT', () => {
    if (running) {
      console.log('\nShutting down (waiting for in-flight work to drain)...');
      running = false;
    }
  });
  process.on('SIGTERM', () => {
    running = false;
  });

  if (await sendHeartbeat(config) !== 'ok') throw new Error('Agent registration failed');
  // Drain on explicit invocation. An empty queue ends the process.
  while (running) {
    const result = await apiFetch('/api/agent/jobs/poll', {
      method: 'POST', body: {mode: 'on-demand'},
    }, config) as {job: Job | null};
    if (!result?.job) break;
    await executeJob(result.job, config);
  }
}

async function sendHeartbeat(config: AgentConfig): Promise<'ok' | 'auth' | 'other'> {
  // Detect all three CLIs in parallel — each times out independently at 2s.
  const [claudeCli, codexCli, geminiCli] = await Promise.all([
    detectCli('claude'),
    detectCli('codex'),
    detectCli('gemini'),
  ]);
  const payload = {
    hostname: hostname(),
    platform: platform(),
    version: AGENT_VERSION,
    claude_cli: claudeCli,
    codex_cli: codexCli,
    gemini_cli: geminiCli,
  };
  try {
    await apiFetch('/api/agent/heartbeat', { method: 'POST', body: payload }, config);
    return 'ok';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[heartbeat] error:', msg);
    return err instanceof ApiError && (err.status === 401 || err.status === 403) ? 'auth' : 'other';
  }
}

// ────────────────────────────────────────────────────────────────
// Poll loop — checks for the next job.
// ────────────────────────────────────────────────────────────────

async function executeJob(job: Job, config: AgentConfig): Promise<void> {
  console.log(`[job ${job.id}] received kind=${job.kind}`);

  const sink = new EventSink(job.id, config);

  let result: Awaited<ReturnType<typeof dispatch>>;
  try {
    result = await dispatch(job, sink, config);
  } catch (err) {
    result = {
      status: 'failed',
      error: `agent internal error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // Close sink BEFORE posting result so the server has all events before
  // seeing the terminal status.
  await sink.close();

  try {
    if (result.status === 'done') {
      await apiFetch(
        `/api/agent/jobs/${job.id}/result`,
        { method: 'POST', body: { status: 'done', result: result.payload } },
        config,
      );
    } else if (result.status === 'defer') {
      await apiFetch(
        `/api/agent/jobs/${job.id}/result`,
        {
          method: 'POST',
          body: {
            status: 'defer',
            retry_after_seconds: result.retry_after_seconds,
            error: result.error,
          },
        },
        config,
      );
    } else {
      await apiFetch(
        `/api/agent/jobs/${job.id}/result`,
        { method: 'POST', body: { status: 'failed', error: result.error } },
        config,
      );
    }
  } catch (err) {
    // If we can't post the result, the server will re-queue via its stale-job timeout.
    console.error(
      `[job ${job.id}] failed to post result:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

// ────────────────────────────────────────────────────────────────
// Claude CLI detection — exported so status.ts can reuse it.
// ────────────────────────────────────────────────────────────────

/**
 * Generic binary-on-PATH detection. Spawns `<bin> <versionFlag>` with a
 * 2s timeout, returns availability + version string. Used by the
 * heartbeat to report claude / codex / gemini availability uniformly.
 */
export async function detectCli(bin: string, versionFlag = '--version'): Promise<{ available: boolean; version?: string }> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      resolve({ available: false });
    }, 2000);

    const child = spawn(bin, [versionFlag], { stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on('close', (code) => {
      clearTimeout(timeout);
      if (code === 0 && output.trim()) {
        resolve({ available: true, version: output.trim() });
      } else {
        resolve({ available: false });
      }
    });
    child.on('error', () => {
      clearTimeout(timeout);
      resolve({ available: false });
    });
  });
}

/** Backwards-compatible wrapper — kept so existing callers still build. */
export async function detectClaudeCli(): Promise<{ available: boolean; version?: string }> {
  return detectCli('claude');
}

// ────────────────────────────────────────────────────────────────
// Utility
// ────────────────────────────────────────────────────────────────
