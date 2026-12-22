/**
 * Stand-in for `claude -p` in the console self-test (UTA_AGENT_CMD). Speaks the same
 * stream-json output and drives the same MCP tools, with a fixed script instead of a model.
 */
import fs from 'node:fs';
import { McpClient } from '../../core/mcp-client.js';

const argv = process.argv.slice(2);
const arg = (k: string) => argv[argv.indexOf(k) + 1];
const prompt = arg('-p');
const servers = JSON.parse(arg('--mcp-config')).mcpServers as Record<string, { url: string }>;
const system = fs.readFileSync(arg('--append-system-prompt-file'), 'utf8');
const out = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n');
const say = (text: string) => out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const done = (result: string) => out({ type: 'result', subtype: 'success', is_error: false, result });

async function client(name: string) {
  return new McpClient(servers[name].url).connect();
}
async function call(c: McpClient, server: string, name: string, args: Record<string, unknown> = {}) {
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: `mcp__${server}__${name}`, input: args }] } });
  const r = await c.call(name, args);
  if (r.isError) throw new Error(`${name}: ${r.text}`);
  return r.text;
}

async function writer() {
  const folder = prompt.match(/Folder: (\S+)/)![1];
  const date = prompt.match(/Case ID: (TC\d{6})-/)![1];
  const given = prompt.match(/Case ID: TC\d{6}-([A-Za-z0-9]+) for a single case/)?.[1];
  const id1 = given ? `${date}-${given}-01` : `${date}-LoginWelcome`;
  const id2 = given ? `${date}-${given}-02` : `${date}-ProfilePage`;
  const uta = await client('uta');
  await call(uta, 'uta', 'uta_case_format');
  const save = async (id: string, md: string) => {
    const r = await uta.call('uta_save_case', { folder, markdown: md });
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__uta__uta_save_case', input: { folder } }] } });
    const alt = r.isError ? r.text.match(/Use (\S+) instead/)?.[1] : undefined;
    if (alt) return save(alt, md.replace(`id: ${id}`, `id: ${alt}`));
    if (r.isError) throw new Error(r.text);
    return id;
  };
  const c1 = `---\nid: ${id1}\ntitle: Login shows the welcome heading\nsuite: console\ntags: [console]\npriority: high\nrole: primary\nmutates: false\nsteps:\n  - "Open {{env.baseUrl}}"\n  - "Log in as role primary"\n  - "HUMAN: Enter the OTP"\nexpected:\n  - id: E1\n    check: text_contains\n    target: "page heading"\n    value: "Welcome"\n---\nFrom tester text.\n`;
  const c2 = `---\nid: ${id2}\ntitle: Profile page\nsuite: console\ntags: [console]\npriority: low\nrole: none\nmutates: false\nsteps:\n  - "Open {{env.baseUrl}}/profile"\nexpected:\n  - id: E1\n    check: text_equals\n    target: "profile name"\n    value: "<TO_CONFIRM: the expected profile name>"\n---\nFrom tester text.\n`;
  const a = await save(id1, c1);
  const b = await save(id2, c2);
  done(`CASE ${a} OK\nCASE ${b} NEEDS_CLARIFICATION`);
}

const ref = (snap: string, re: RegExp) => {
  const line = snap.split('\n').find((l) => re.test(l));
  const m = line?.match(/\[ref=([^\]]+)\]/);
  if (!m) throw new Error(`no element for ${re} in snapshot:\n${snap.slice(0, 1500)}`);
  return m[1];
};

async function executor() {
  const runId = prompt.match(/runId=(\S+)/)![1];
  const caseId = prompt.match(/case=(\S+)/)![1];
  const resume = prompt.match(/resumeFromStep=(\d+)/);
  const uta = await client('uta');
  const pw = await client('playwright');
  const plan = JSON.parse(await call(uta, 'uta', 'uta_get_case_plan', { runId, caseId }));
  const c = plan.case ?? plan;
  const ev = c.mcpEvidenceDir;
  const startedAt = new Date().toISOString();
  if (!resume) {
    await call(pw, 'playwright', 'browser_navigate', { url: plan.baseUrl ?? c.baseUrl });
    let snap = await call(pw, 'playwright', 'browser_snapshot');
    await call(pw, 'playwright', 'browser_type', { element: 'Username', target: ref(snap, /textbox "Username"/), text: c.credentials.usernameSecret });
    await call(pw, 'playwright', 'browser_type', { element: 'Password', target: ref(snap, /textbox "Password"/), text: c.credentials.passwordSecret });
    await call(pw, 'playwright', 'browser_click', { element: 'Log in', target: ref(snap, /button "Log in"/) });
    snap = await call(pw, 'playwright', 'browser_snapshot');
    await call(pw, 'playwright', 'browser_take_screenshot', { filename: `${ev}/human-step-3.png` });
    await call(uta, 'uta', 'uta_save_progress', { runId, caseId, progress: { steps: [{ n: 1, outcome: 'done', durationMs: 100 }, { n: 2, outcome: 'done', durationMs: 100 }] } });
    say('An OTP screen appeared; pausing for the person.');
    if (!system.includes('uta_wait_for_human')) return done(`HUMAN_NEEDED ${caseId} step=3: Enter the OTP shown on your phone in the browser, then press Done.`);
    let w = 'still_waiting';
    let calls = 0;
    while (w.includes('still_waiting')) {
      w = await call(uta, 'uta', 'uta_wait_for_human', { runId, caseId, step: 3, instruction: 'Enter the OTP shown on your phone in the browser, then press Done.' });
      calls++;
    }
    say(`wait answered ${w} after ${calls} call(s)`);
    if (!w.includes('done') || w.includes('not_done')) {
      await call(uta, 'uta', 'uta_record_case', { runId, draft: { id: caseId, startedAt, durationMs: 1, override: 'BLOCKED', overrideReason: 'human step 3 not completed', failureCategory: 'environment', categoryReason: 'OTP not entered' } });
      return done(`RECORDED ${caseId} BLOCKED`);
    }
  }
  const h = await call(pw, 'playwright', 'browser_evaluate', { function: "() => document.querySelector('h1')?.innerText ?? null" });
  say('evaluate: ' + h.slice(0, 600));
  const actual = (h.match(/Result\s*\n"([^"]*)"/) ?? [])[1] ?? null;
  await call(pw, 'playwright', 'browser_take_screenshot', { filename: `${ev}/final.png` });
  const draft = {
    id: caseId, startedAt, durationMs: 1200,
    steps: [{ n: 1, outcome: 'done', durationMs: 100 }, { n: 2, outcome: 'done', durationMs: 100 }, { n: 3, outcome: 'human', durationMs: 0, note: 'OTP entered by a person' }],
    checks: [{ id: 'E1', actual, evidence: [] }],
    evidence: [`${ev}/final.png`], consoleErrors: [], failedRequests: [], humanInterventions: ['step 3 OTP'], notes: '',
  };
  const r = await call(uta, 'uta', 'uta_record_case', { runId, draft });
  done(`RECORDED ${caseId} ${(r.match(/\b(PASS|FAIL|PARTIAL|BLOCKED|ERROR)\b/) ?? [])[1] ?? '?'}`);
}

(system.includes("plain-language test description") ? writer() : executor()).catch((e) => {
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: String(e?.message ?? e) });
  process.exit(1);
});
