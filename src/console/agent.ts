/**
 * Runs Claude Code headless (claude -p) with only the MCP servers we pass and no built-in
 * tools, and streams what it does. UTA_AGENT_CMD can point at another executable (self-tests).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface AgentEvent { kind: 'tool' | 'text' | 'stderr'; name?: string; input?: unknown; text?: string }
export interface AgentResult { finalText: string; isError: boolean; exitCode: number | null }

export function claudeAuthConfigured(): boolean {
  return !!(process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_USE_BEDROCK || process.env.CLAUDE_CODE_USE_VERTEX);
}

export function runAgent(opts: {
  prompt: string;
  systemPrompt: string;
  servers: Record<string, string>; // name -> http url
  onEvent: (e: AgentEvent) => void;
  signal?: AbortSignal;
  maxTurns?: number;
}): Promise<AgentResult> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uta-agent-'));
  const sp = path.join(dir, 'system.md');
  fs.writeFileSync(sp, opts.systemPrompt);
  const mcp = { mcpServers: Object.fromEntries(Object.entries(opts.servers).map(([k, url]) => [k, { type: 'http', url }])) };
  const args = [
    '-p', opts.prompt,
    '--output-format', 'stream-json', '--verbose',
    '--mcp-config', JSON.stringify(mcp), '--strict-mcp-config',
    '--tools', '',
    '--allowedTools', Object.keys(opts.servers).map((s) => `mcp__${s}`).join(','),
    '--permission-mode', 'dontAsk',
    '--append-system-prompt-file', sp,
    '--no-session-persistence',
    '--max-turns', String(opts.maxTurns ?? 200),
    ...(process.env.UTA_AGENT_MODEL ? ['--model', process.env.UTA_AGENT_MODEL] : []),
  ];
  const cmd = process.env.UTA_AGENT_CMD || 'claude';
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: process.cwd(), env: { MCP_TOOL_TIMEOUT: '300000', ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    opts.signal?.addEventListener('abort', () => child.kill('SIGTERM'));
    let buf = '';
    let finalText = '';
    let isError = false;
    child.stdout.on('data', (d) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let ev: any;
        try {
          ev = JSON.parse(line);
        } catch {
          opts.onEvent({ kind: 'text', text: line });
          continue;
        }
        if (ev.type === 'assistant') {
          for (const c of ev.message?.content ?? []) {
            if (c.type === 'tool_use') opts.onEvent({ kind: 'tool', name: String(c.name).replace(/^mcp__[^_]+__/, ''), input: c.input });
            else if (c.type === 'text' && c.text?.trim()) opts.onEvent({ kind: 'text', text: c.text });
          }
        } else if (ev.type === 'result') {
          finalText = String(ev.result ?? '');
          isError = !!ev.is_error || (ev.subtype && ev.subtype !== 'success');
        }
      }
    });
    child.stderr.on('data', (d) => opts.onEvent({ kind: 'stderr', text: String(d).trim() }));
    child.on('error', (e) => {
      isError = true;
      finalText = `Could not start ${cmd}: ${e.message}`;
    });
    child.on('close', (code) => {
      fs.rmSync(dir, { recursive: true, force: true });
      resolve({ finalText, isError: isError || code !== 0, exitCode: code });
    });
  });
}
