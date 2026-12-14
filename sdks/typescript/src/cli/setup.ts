// `algohash setup`: add this terminal's AlgoHash MCP servers to the coding agents on this computer.
// Each entry runs `algohash mcp <server>` (stdio), so the agent holds no key and needs no login of
// its own: `algohash login` once, every agent here can use Studio, Team and Voice.
//
// Agents: Claude Code (through its own `claude mcp` command), Codex (~/.codex/config.toml),
// Cursor (~/.cursor/mcp.json), Gemini CLI (~/.gemini/settings.json). A config file is changed only
// when its agent's folder already exists, or when that agent is named on the command line.
// The file is replaced atomically and the old one kept once as <file>.algohash.bak.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const AGENTS = ["claude", "codex", "cursor", "gemini"] as const;
export type Agent = (typeof AGENTS)[number];
export interface Launch { command: string; args: string[] }
export const entryName = (server: string) => `algohash-${server}`;

/**
 * How an agent should start `algohash mcp <server>`. A copy run through npx lives in a cache that
 * npm may clear, so that case goes through npx again; otherwise the exact node + script path.
 */
export function launchFor(server: string, script = process.argv[1] || "", node = process.execPath): Launch {
  let real = script;
  try { real = fs.realpathSync(script); } catch { /* keep */ }
  if (!real || /[\\/]_npx[\\/]/.test(real)) return { command: "npx", args: ["-y", "@algohash/mcp", "mcp", server] };
  return { command: node, args: [real, "mcp", server] };
}

const tomlStr = (s: string) => JSON.stringify(s);   // a JSON string is a valid TOML basic string
/** Codex config.toml with [mcp_servers.<name>] set to `l` (replacing an earlier block of that name). */
export function codexToml(src: string, name: string, l: Launch): string {
  const head = `[mcp_servers.${name}]`;
  const block = `${head}\ncommand = ${tomlStr(l.command)}\nargs = [${l.args.map(tomlStr).join(", ")}]\n`;
  const lines = src.split("\n");
  const at = lines.findIndex((x) => x.trim() === head);
  if (at < 0) return (src && !src.endsWith("\n") ? src + "\n" : src) + (src.trim() ? "\n" : "") + block;
  let end = at + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end])) end++;
  const rest = lines.slice(end).join("\n");
  return [...lines.slice(0, at), block.trimEnd(), ...(rest ? ["", rest.replace(/^\n+/, "")] : [""])].join("\n");
}
/** JSON config with mcpServers.<name> = `l` (Cursor, Gemini CLI). Throws on a file that is not a JSON object. */
export function jsonConfig(src: string, name: string, l: Launch): string {
  const j = src.trim() ? JSON.parse(src) : {};
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("not a JSON object");
  if (!j.mcpServers || typeof j.mcpServers !== "object") j.mcpServers = {};
  j.mcpServers[name] = { command: l.command, args: l.args };
  return JSON.stringify(j, null, 2) + "\n";
}

function writeAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file) && !fs.existsSync(file + ".algohash.bak")) fs.copyFileSync(file, file + ".algohash.bak");
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600 });
  fs.renameSync(tmp, file);
}
const read = (f: string) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };

export interface SetupResult { agent: Agent; ok: boolean; where: string; note?: string }

export function setupAgent(agent: Agent, servers: string[], o: { named: boolean; scope?: string; home?: string; launch?: (s: string) => Launch; run?: typeof spawnSync } = { named: false }): SetupResult {
  const home = o.home || os.homedir();
  const launch = o.launch || ((s: string) => launchFor(s));
  const run = o.run || spawnSync;
  if (agent === "claude") {
    const probe = run("claude", ["--version"], { stdio: "ignore", shell: false });
    if (probe.error || probe.status !== 0) return { agent, ok: false, where: "claude", note: "Claude Code (claude) is not on PATH" };
    const scope = o.scope || "user";
    for (const s of servers) {
      const name = entryName(s);
      run("claude", ["mcp", "remove", "-s", scope, name], { stdio: "ignore", shell: false });
      const r = run("claude", ["mcp", "add-json", "-s", scope, name, JSON.stringify({ type: "stdio", ...launch(s) })], { stdio: "ignore", shell: false });
      if (r.error || r.status !== 0) return { agent, ok: false, where: `claude mcp (${scope})`, note: `claude mcp add-json ${name} failed` };
    }
    return { agent, ok: true, where: `claude mcp (${scope} scope)` };
  }
  const file = agent === "codex" ? path.join(home, ".codex", "config.toml")
    : agent === "cursor" ? path.join(home, ".cursor", "mcp.json") : path.join(home, ".gemini", "settings.json");
  if (!o.named && !fs.existsSync(path.dirname(file))) return { agent, ok: false, where: file, note: "not installed here" };
  let text = read(file);
  try {
    for (const s of servers) text = agent === "codex" ? codexToml(text, entryName(s), launch(s)) : jsonConfig(text, entryName(s), launch(s));
  } catch (e) { return { agent, ok: false, where: file, note: `left unchanged: ${e instanceof Error ? e.message : e}` }; }
  writeAtomic(file, text);
  return { agent, ok: true, where: file };
}

/** The generic block for any other agent: {"mcpServers": {...}}. */
export function printable(servers: string[], launch: (s: string) => Launch = (s) => launchFor(s)): string {
  return JSON.stringify({ mcpServers: Object.fromEntries(servers.map((s) => [entryName(s), launch(s)])) }, null, 2) + "\n";
}
