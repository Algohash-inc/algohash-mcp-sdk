// Browser login choice, agent setup files and the stdio MCP proxy.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { shouldOpenBrowser, openerFor, openBrowser } from "../dist/cli/browser.js";
import { codexToml, jsonConfig, setupAgent, printable, launchFor, entryName } from "../dist/cli/setup.js";
import { runProxy, sseMessages } from "../dist/cli/proxy.js";

// ── browser ────────────────────────────────────────────────────────────────
test("browser opens on a local desktop terminal only", () => {
  const mac = { tty: true, env: {}, platform: "darwin" };
  assert.equal(shouldOpenBrowser(mac).open, true);
  assert.equal(shouldOpenBrowser({ ...mac, env: { SSH_CONNECTION: "1 2 3 4" } }).open, false, "SSH: the browser would open on the other machine");
  assert.equal(shouldOpenBrowser({ ...mac, env: { CI: "1" } }).open, false);
  assert.equal(shouldOpenBrowser({ ...mac, tty: false }).open, false);
  assert.equal(shouldOpenBrowser({ ...mac, force: false }).open, false);
  assert.equal(shouldOpenBrowser({ ...mac, env: { ALGOHASH_NO_BROWSER: "1" } }).open, false);
  assert.equal(shouldOpenBrowser({ ...mac, env: { BROWSER: "none" } }).open, false);
  assert.equal(shouldOpenBrowser({ tty: true, env: {}, platform: "linux" }).open, false, "Linux without a display");
  assert.equal(shouldOpenBrowser({ tty: true, env: { DISPLAY: ":0" }, platform: "linux" }).open, true);
  assert.equal(shouldOpenBrowser({ ...mac, env: { SSH_TTY: "/dev/ttys1" }, force: true }).open, true, "--browser wins over SSH");
  assert.equal(shouldOpenBrowser({ ...mac, env: { ALGOHASH_NO_BROWSER: "1" }, force: true }).open, false, "an explicit off wins over --browser");
});

test("the URL goes to the opener as one argument, never through a shell", () => {
  const u = "https://console.algohash.ai/mcp/device?code=RJLL-KRQF";
  assert.deepEqual(openerFor(u, "darwin", {}), { cmd: "open", args: [u] });
  assert.deepEqual(openerFor(u, "win32", {}), { cmd: "rundll32", args: ["url.dll,FileProtocolHandler", u] });
  assert.deepEqual(openerFor(u, "linux", {}), { cmd: "xdg-open", args: [u] });
  assert.deepEqual(openerFor(u, "linux", { BROWSER: "/usr/bin/firefox" }), { cmd: "/usr/bin/firefox", args: [u] });
  assert.deepEqual(openerFor(u, "linux", { BROWSER: "firefox %s; rm -rf ~" }), { cmd: "xdg-open", args: [u] }, "a BROWSER with a template or shell bits is ignored");
});

test("only a link on the asked server is opened", async () => {
  assert.equal(await openBrowser("https://evil.example/mcp/device", "https://console.algohash.ai"), false);
  assert.equal(await openBrowser("javascript:alert(1)", "https://console.algohash.ai"), false);
  assert.equal(await openBrowser("not a url", "https://console.algohash.ai"), false);
});

// ── setup ──────────────────────────────────────────────────────────────────
const L = (s) => ({ command: "/usr/local/bin/node", args: ["/opt/algohash/dist/cli/main.js", "mcp", s] });

test("codex config: adds a block, replaces it again without touching the rest", () => {
  const src = 'model = "o5"\n\n[mcp_servers.other]\ncommand = "x"\n';
  const once = codexToml(src, "algohash-studio", L("studio"));
  assert.match(once, /\[mcp_servers\.algohash-studio\]\ncommand = "\/usr\/local\/bin\/node"\nargs = \["\/opt\/algohash\/dist\/cli\/main\.js", "mcp", "studio"\]/);
  assert.ok(once.startsWith(src), "existing settings stay as they were");
  const twice = codexToml(once, "algohash-studio", { command: "npx", args: ["-y", "@algohash/mcp", "mcp", "studio"] });
  assert.equal((twice.match(/algohash-studio/g) || []).length, 1, "no duplicate block");
  assert.match(twice, /command = "npx"/);
  assert.match(twice, /\[mcp_servers\.other\]\ncommand = "x"/);
  const mid = codexToml('[mcp_servers.algohash-team]\ncommand = "old"\n\n[profile]\nx = 1\n', "algohash-team", L("team"));
  assert.match(mid, /\[profile\]\nx = 1/, "a block after it survives");
  assert.doesNotMatch(mid, /"old"/);
});

test("json config (Cursor, Gemini CLI): merges into mcpServers, refuses a broken file", () => {
  const out = JSON.parse(jsonConfig('{"theme":"dark","mcpServers":{"x":{"command":"y"}}}', "algohash-voice", L("voice")));
  assert.equal(out.theme, "dark");
  assert.deepEqual(out.mcpServers.x, { command: "y" });
  assert.deepEqual(out.mcpServers["algohash-voice"], L("voice"));
  assert.throws(() => jsonConfig("{broken", "a", L("a")));
  assert.throws(() => jsonConfig("[1]", "a", L("a")));
});

test("setupAgent writes only where the agent is installed, keeps a backup, never a token", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ah-setup-"));
  try {
    const r0 = setupAgent("cursor", ["studio"], { named: false, home, launch: L });
    assert.equal(r0.ok, false, "no ~/.cursor = Cursor not installed, nothing written");
    assert.equal(fs.existsSync(path.join(home, ".cursor")), false);
    fs.mkdirSync(path.join(home, ".cursor"));
    fs.writeFileSync(path.join(home, ".cursor", "mcp.json"), '{"mcpServers":{}}');
    const r1 = setupAgent("cursor", ["studio", "team"], { named: false, home, launch: L });
    assert.equal(r1.ok, true);
    const j = JSON.parse(fs.readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"));
    assert.deepEqual(Object.keys(j.mcpServers).sort(), ["algohash-studio", "algohash-team"]);
    assert.ok(fs.existsSync(path.join(home, ".cursor", "mcp.json.algohash.bak")));
    assert.doesNotMatch(fs.readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"), /smk_|tmk_|vmk_|Bearer/);
    const r2 = setupAgent("codex", ["voice"], { named: true, home, launch: L });
    assert.equal(r2.ok, true, "named agent: folder is created");
    assert.match(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), /\[mcp_servers\.algohash-voice\]/);
    fs.mkdirSync(path.join(home, ".gemini"));
    fs.writeFileSync(path.join(home, ".gemini", "settings.json"), "{not json");
    const r3 = setupAgent("gemini", ["studio"], { named: false, home, launch: L });
    assert.equal(r3.ok, false);
    assert.equal(fs.readFileSync(path.join(home, ".gemini", "settings.json"), "utf8"), "{not json", "a file it cannot read is left alone");
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("Claude Code goes through its own `claude mcp` command, no shell", () => {
  const calls = [];
  const run = (cmd, args, opts) => { calls.push({ cmd, args, shell: opts.shell }); return { status: 0 }; };
  const r = setupAgent("claude", ["studio"], { named: false, launch: L, run });
  assert.equal(r.ok, true);
  assert.ok(calls.every((c) => c.cmd === "claude" && c.shell === false));
  const add = calls.find((c) => c.args[1] === "add-json");
  assert.deepEqual(add.args.slice(0, 5), ["mcp", "add-json", "-s", "user", "algohash-studio"]);
  assert.deepEqual(JSON.parse(add.args[5]), { type: "stdio", ...L("studio") });
  const missing = setupAgent("claude", ["studio"], { named: true, launch: L, run: () => ({ status: null, error: new Error("ENOENT") }) });
  assert.equal(missing.ok, false);
});

test("launch: a copy in the npx cache goes back through npx", () => {
  assert.deepEqual(launchFor("team", "/Users/you/.npm/_npx/abc/node_modules/@algohash/mcp/dist/cli/main.js", "/n"), { command: "npx", args: ["-y", "@algohash/mcp", "mcp", "team"] });
  assert.equal(entryName("voice"), "algohash-voice");
  assert.deepEqual(JSON.parse(printable(["studio"], L)), { mcpServers: { "algohash-studio": L("studio") } });
});

// ── proxy ──────────────────────────────────────────────────────────────────
test("SSE bodies are split into messages", () => {
  const b = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n: ping\n\ndata: {"jsonrpc":"2.0",\ndata: "method":"x"}\n\n';
  assert.deepEqual(sseMessages(b), [{ jsonrpc: "2.0", id: 1, result: {} }, { jsonrpc: "2.0", method: "x" }]);
});

test("proxy: forwards JSON-RPC, keeps the session, refreshes once on 401, answers errors in JSON-RPC", async () => {
  const seen = [];
  let tokenNo = 0;
  const fake = async (url, init) => {
    seen.push({ url, method: init.method, h: init.headers, body: init.body });
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    const msg = JSON.parse(init.body);
    if (init.headers.authorization === "Bearer t1" && msg.method === "tools/list") return new Response("{}", { status: 401 });
    if (msg.method === "initialize") return new Response(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18" } }), { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "sess-1" } });
    if (msg.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (msg.method === "tools/list") return new Response(`data: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [] } })}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
    return new Response("oops", { status: 500, headers: { "content-type": "text/plain" } });
  };
  const input = new PassThrough(), output = new PassThrough();
  let got = "";
  output.on("data", (c) => { got += c; });
  const done = runProxy({ endpoint: "https://console.algohash.ai/mcp/studio", input, output, log: () => {}, fetchImpl: fake,
    token: async (force) => { if (force || !tokenNo) tokenNo++; return `t${tokenNo}`; } });
  const say = (m) => input.write(JSON.stringify(m) + "\n");
  say({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  await new Promise((r) => setTimeout(r, 30));
  say({ jsonrpc: "2.0", method: "notifications/initialized" });
  await new Promise((r) => setTimeout(r, 30));
  say({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  await new Promise((r) => setTimeout(r, 30));
  say({ jsonrpc: "2.0", id: 3, method: "boom" });
  input.write("not json\n");
  await new Promise((r) => setTimeout(r, 30));
  input.end();
  await done;
  const lines = got.trim().split("\n").map((l) => JSON.parse(l));
  const byId = Object.fromEntries(lines.filter((l) => l.id != null).map((l) => [l.id, l]));
  assert.equal(byId[1].result.protocolVersion, "2025-06-18");
  assert.deepEqual(byId[2].result, { tools: [] }, "401 → refreshed token → retried");
  assert.equal(byId[3].error.code, -32000);
  assert.ok(lines.some((l) => l.id === null && l.error && l.error.code === -32700));
  assert.equal(lines.length, 4, "a notification gets no answer");
  const posts = seen.filter((s) => s.method === "POST");
  assert.equal(posts[0].h["mcp-session-id"], undefined);
  assert.ok(posts.slice(1).every((p) => p.h["mcp-session-id"] === "sess-1"), "session id kept after initialize");
  assert.ok(posts.slice(1).every((p) => p.h["mcp-protocol-version"] === "2025-06-18"));
  const retry = posts.filter((p) => JSON.parse(p.body).method === "tools/list");
  assert.deepEqual(retry.map((p) => p.h.authorization), ["Bearer t1", "Bearer t2"]);
  assert.equal(seen.at(-1).method, "DELETE", "session closed on exit");
});

test("proxy refuses a plain-http remote endpoint", () => {
  assert.throws(() => runProxy({ endpoint: "http://console.algohash.ai/mcp/studio", token: async () => "x", input: new PassThrough(), output: new PassThrough() }));
});
