// `algohash mcp <server>`: a stdio MCP server that forwards to the remote AlgoHash MCP server
// (Streamable HTTP) with this terminal's login. Any agent that runs local MCP servers (Claude Code,
// Codex, Cursor, Gemini CLI, …) can use it; the agent never holds a key, and the 24-hour access
// token is refreshed here before it runs out.
//
// stdin/stdout carry newline-delimited JSON-RPC (MCP stdio transport). Nothing else is written to
// stdout; notes go to stderr.
import { createInterface } from "node:readline";
import { assertSafeEndpoint } from "../client.js";

export interface ProxyOptions {
  endpoint: string;
  /** A token good for a while; `force` = the server refused the last one, get a new one. */
  token(force: boolean): Promise<string>;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  log?: (line: string) => void;
  fetchImpl?: typeof fetch;
}

type Msg = { jsonrpc?: string; id?: string | number | null; method?: string; result?: unknown; error?: unknown };

/** Split a text/event-stream body into the JSON-RPC messages it carries. */
export function sseMessages(body: string): unknown[] {
  const out: unknown[] = [];
  for (const block of body.replace(/\r\n/g, "\n").split(/\n\n+/)) {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
    if (!data) continue;
    try { out.push(JSON.parse(data)); } catch { /* not JSON: skip */ }
  }
  return out;
}

export function runProxy(o: ProxyOptions): Promise<void> {
  assertSafeEndpoint(o.endpoint);
  const out = o.output || process.stdout;
  const log = o.log || ((l: string) => process.stderr.write(`[algohash mcp] ${l}\n`));
  const doFetch = o.fetchImpl || fetch;
  let sessionId = "";
  let protocol = "";
  const write = (m: unknown) => { out.write(JSON.stringify(m) + "\n"); };
  const fail = (id: Msg["id"], message: string) => { if (id !== undefined && id !== null) write({ jsonrpc: "2.0", id, error: { code: -32000, message } }); };

  async function send(raw: string, msg: Msg | Msg[]): Promise<void> {
    const ids = (Array.isArray(msg) ? msg : [msg]).map((m) => m && m.id).filter((x) => x !== undefined && x !== null);
    let res: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      let tok: string;
      try { tok = await o.token(attempt > 0); }
      catch (e) { for (const id of ids) fail(id, `not signed in: ${e instanceof Error ? e.message : e}. Run: algohash login`); return; }
      try {
        res = await doFetch(o.endpoint, {
          method: "POST", redirect: "error",
          headers: {
            authorization: `Bearer ${tok}`, "content-type": "application/json", accept: "application/json, text/event-stream",
            ...(sessionId ? { "mcp-session-id": sessionId } : {}), ...(protocol ? { "mcp-protocol-version": protocol } : {}),
          },
          body: raw,
        });
      } catch (e: any) {
        for (const id of ids) fail(id, `cannot reach ${new URL(o.endpoint).host}: ${e?.cause?.code || e?.message || e}`);
        return;
      }
      if (res.status !== 401) break;
      await res.text().catch(() => "");
      if (attempt === 0) log("token refused, refreshing");
    }
    if (!res) return;
    const sid = res.headers.get("mcp-session-id");
    if (sid) sessionId = sid;
    if (res.status === 401) { for (const id of ids) fail(id, "this terminal's login was refused. Run: algohash login"); return; }
    if (res.status === 202 || res.status === 204) { await res.text().catch(() => ""); return; }
    const type = String(res.headers.get("content-type") || "");
    const body = await res.text();
    let msgs: unknown[] = [];
    if (type.includes("text/event-stream")) msgs = sseMessages(body);
    else { try { const j = JSON.parse(body); msgs = Array.isArray(j) ? j : [j]; } catch { msgs = []; } }
    if (!msgs.length) { for (const id of ids) fail(id, `HTTP ${res.status} from ${new URL(o.endpoint).host}`); return; }
    for (const m of msgs) {
      const mm = m as Msg & { result?: { protocolVersion?: string } };
      if (mm && mm.result && typeof mm.result.protocolVersion === "string") protocol = mm.result.protocolVersion;
      write(m);
    }
  }

  return new Promise((resolve) => {
    const rl = createInterface({ input: o.input || process.stdin, crlfDelay: Infinity });
    const pending = new Set<Promise<void>>();
    rl.on("line", (line) => {
      const raw = line.trim();
      if (!raw) return;
      let msg: Msg | Msg[];
      try { msg = JSON.parse(raw); } catch { write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); return; }
      const p = send(raw, msg).catch((e) => log(`error: ${e instanceof Error ? e.message : e}`));
      pending.add(p); p.finally(() => pending.delete(p));
    });
    rl.on("close", async () => {
      await Promise.allSettled([...pending]);
      if (sessionId) {
        // End the server session; best effort.
        try { const tok = await o.token(false); await doFetch(o.endpoint, { method: "DELETE", headers: { authorization: `Bearer ${tok}`, "mcp-session-id": sessionId } }); } catch { /* ignore */ }
      }
      resolve();
    });
  });
}
