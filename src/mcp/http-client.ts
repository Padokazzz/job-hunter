// Cliente Streamable HTTP para ferramentas MCP. Nunca expõe a URL que contém o token.
export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: { properties?: Record<string, unknown>; required?: string[] };
}
interface ConnectionOptions {
  url: string;
  token?: string;
  tokenQuery?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}
export interface McpCallOptions extends ConnectionOptions {
  tool: string;
  args: Record<string, unknown>;
}

interface McpResponse {
  id?: number;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: unknown;
    tools?: McpTool[];
    protocolVersion?: string;
    isError?: boolean;
  };
  error?: { code?: number };
}

interface Session {
  sessionId?: string;
  protocolVersion?: string;
}

export class McpRequestError extends Error {
  constructor(readonly status?: number, readonly method?: string) {
    super(status ? `MCP: HTTP ${status}.` : "MCP: resposta de erro da ferramenta.");
  }
}

export class McpTimeoutError extends Error {
  constructor(readonly method: string) {
    super("MCP: tempo limite da requisição.");
  }
}

function parseEvent(event: string): McpResponse | undefined {
  const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart()).join("\n");
  if (!data) return undefined;
  try { return JSON.parse(data) as McpResponse; }
  catch { return undefined; }
}

async function readResponse(response: Response, id: number) {
  if (!response.body) return null;
  const stream = response.headers.get("content-type")?.includes("text/event-stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 2 * 1024 * 1024) throw new McpRequestError();
      buffer += decoder.decode(value, { stream: true });
      if (stream) {
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() ?? "";
        for (const event of events) {
          const message = parseEvent(event);
          if (message?.id === id) return message;
        }
      }
    }
    buffer += decoder.decode();
    const message = stream ? parseEvent(buffer) : buffer.trim() ? JSON.parse(buffer) as McpResponse : null;
    return message?.id === id ? message : null;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function post(opts: ConnectionOptions, body: Record<string, unknown>, session: Session) {
  const method = String(body.method);
  const endpoint = new URL(opts.url);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password) throw new McpRequestError();
  if (opts.token) endpoint.searchParams.set(opts.tokenQuery ?? "token", opts.token);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (session.sessionId) headers["Mcp-Session-Id"] = session.sessionId;
  if (session.protocolVersion) headers["MCP-Protocol-Version"] = session.protocolVersion;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 15_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  try {
    const response = await fetch(endpoint, {
      signal, redirect: "error", method: "POST", headers, body: JSON.stringify(body),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new McpRequestError(response.status, method);
    }
    session.sessionId = response.headers.get("mcp-session-id") ?? session.sessionId;
    if (typeof body.id === "number") return await readResponse(response, body.id);
    void response.body?.cancel().catch(() => {});
    return null;
  } catch (error) {
    if (signal.aborted && !(error instanceof McpRequestError)) throw new McpTimeoutError(method);
    throw error;
  }
}

async function initialize(opts: ConnectionOptions) {
  const session: Session = {};
  const result = await post(opts, {
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "job-hunter", version: "0.1" } },
  }, session);
  if (!result?.result || result.error) throw new McpRequestError();
  session.protocolVersion = result.result.protocolVersion;
  await post(opts, { jsonrpc: "2.0", method: "notifications/initialized" }, session);
  return session;
}

export async function listMcpTools(opts: ConnectionOptions): Promise<McpTool[]> {
  const session = await initialize(opts);
  const response = await post(opts, { jsonrpc: "2.0", id: 2, method: "tools/list" }, session);
  if (response?.error) throw new McpRequestError();
  return response?.result?.tools ?? [];
}

export async function callMcpTool(opts: McpCallOptions): Promise<unknown | null> {
  const session = await initialize(opts);
  const response = await post(opts, {
    jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: opts.tool, arguments: opts.args },
  }, session);
  if (!response?.result || response.error || response.result.isError) throw new McpRequestError();
  if (response.result.structuredContent != null) return response.result.structuredContent;
  const text = response.result.content?.find((item) => item.type === "text")?.text;
  if (!text) return null;
  try { return JSON.parse(text); }
  catch { return text; }
}
