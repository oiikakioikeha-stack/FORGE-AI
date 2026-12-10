import { spawn } from 'node:child_process';
import { redactSecrets, scrubbedEnv } from './safety';

export interface RunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
}

export interface RunOptions {
  cwd: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  onData?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  signal?: AbortSignal;
}

/**
 * Runs a command with the project folder as working directory, a hard timeout, an output cap and
 * a credential-free environment. Output is redacted before being returned. The caller is
 * responsible for classifying/approving the command first (see safety.classifyCommand).
 */
export function runCommand(command: string, opts: RunOptions): Promise<RunResult> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const cap = opts.maxOutputBytes ?? 200_000;
  const started = Date.now();
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const child = spawn(command, {
      cwd: opts.cwd,
      env: scrubbedEnv(),
      shell: isWin ? 'cmd.exe' : '/bin/sh',
      windowsHide: true,
      detached: !isWin,
    });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const killTree = () => {
      try {
        if (isWin && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
        else if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already gone */
        }
      }
    };

    const append = (which: 'stdout' | 'stderr') => (buf: Buffer) => {
      const text = buf.toString('utf8');
      opts.onData?.(redactSecrets(text), which);
      if (stdout.length + stderr.length >= cap) {
        truncated = true;
        return;
      }
      if (which === 'stdout') stdout += text;
      else stderr += text;
    };
    child.stdout.on('data', append('stdout'));
    child.stderr.on('data', append('stderr'));

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);
    const onAbort = () => killTree();
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (code: number | null, extraErr = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode: code,
        stdout: redactSecrets(stdout),
        stderr: redactSecrets(stderr + extraErr),
        timedOut,
        truncated,
        durationMs: Date.now() - started,
      });
    };
    child.on('error', (e) => finish(null, `\n[falha ao iniciar: ${e.message}]`));
    child.on('close', (code) => finish(code));
  });
}
