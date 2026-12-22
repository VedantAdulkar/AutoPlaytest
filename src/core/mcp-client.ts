/**
 * Minimal Playwright MCP client over streamable HTTP (JSON-RPC). Used by self-tests
 * and health checks only; Claude Code is the real client in agent mode.
 */
export class McpClient {
  private session?: string;
  private nextId = 1;
  constructor(private url: string) {}

  private async rpc(method: string, params: unknown, notify = false): Promise<any> {
    const body = notify ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: this.nextId++, method, params };
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(this.session ? { 'mcp-session-id': this.session } : {}),
      },
      body: JSON.stringify(body),
    });
    this.session ??= res.headers.get('mcp-session-id') ?? undefined;
    if (notify) return;
    const text = await res.text();
    const json = text.startsWith('{') ? JSON.parse(text) : JSON.parse(text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).pop() ?? '{}');
    if (json.error) throw new Error(`${method}: ${json.error.message}`);
    return json.result;
  }

  async connect() {
    await this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'uta-selftest', version: '1' } });
    await this.rpc('notifications/initialized', {}, true);
    return this;
  }
  async tools(): Promise<string[]> {
    return (await this.rpc('tools/list', {})).tools.map((t: { name: string }) => t.name);
  }
  /** Returns the concatenated text content of a tool call. */
  async call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
    const r = await this.rpc('tools/call', { name, arguments: args });
    return { text: (r.content ?? []).filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('\n'), isError: !!r.isError };
  }
}
