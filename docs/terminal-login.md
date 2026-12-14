# Terminal login

Sign a terminal in to AlgoHash with one command. There is no key to copy: your browser opens,
you check a short code, approve with Face ID or Touch ID (your passkey), and the CLI stores the
login for you. It works like `gcloud auth login`.

```bash
npx @algohash/mcp login
```

Terminal login covers every AlgoHash MCP server: **Studio** (`/mcp/studio`), **Team** (`/mcp/team`)
and **Voice** (`/mcp/voice`, when your account can use it). One login gives the terminal one key
for each server. Static `smk_` / `tmk_` / `vmk_` keys and the OAuth connector flow for Claude and
ChatGPT keep working as before.

## What you see

On a computer with a browser:

1. The terminal opens your default browser at `https://console.algohash.ai/mcp/device?code=…`
   and shows the same link in case it did not open.
2. Sign in to AlgoHash in that browser if you are not already.
3. The page **Let this terminal sign in?** shows the code to match, the app, the machine name
   (marked "not verified"), where the request came from, the servers and your account.
   Switches: **Read** (always on), **Edit** (on), **Spend HWT** (off).
4. **Approve with Face ID**: the passkey prompt (Touch ID, Face ID, Windows Hello, or your phone)
   unlocks it. The page then says the terminal is signed in; go back to the terminal.

Over SSH, in CI, on Linux without a display, or with `--no-browser`, the terminal shows a QR code
and the link instead: open it on your phone and approve there. `--qr` shows the QR code in browser
mode too.

When you approve, the terminal shows the account (masked), the servers, the access you gave and
where the login is saved: macOS Keychain, the system keyring, or
`~/.config/algohash/credentials.json` (mode `0600`).

## Every agent on this computer

```bash
npx @algohash/mcp setup
```

`setup` adds `algohash-studio`, `algohash-team` and `algohash-voice` to each coding agent it finds:
Claude Code (through `claude mcp add-json`, user scope), Codex (`~/.codex/config.toml`), Cursor
(`~/.cursor/mcp.json`) and Gemini CLI (`~/.gemini/settings.json`). Name agents to pick them
(`algohash setup claude codex`); `--print` prints the block for any other agent.

Each entry runs `algohash mcp <server>`: a local stdio MCP server that forwards to AlgoHash with
this terminal's login and refreshes the 24-hour token itself. No key is written into any agent's
config, and one `algohash logout` disconnects every agent at once. A config file is changed only
when its agent is installed (or named); the old file is kept once as `<file>.algohash.bak`.

## Spending

Spending is off after login, even if your static keys can spend. Turn it on for one terminal in
AlgoHash: **MCP Hub → Connected terminals** (Face ID). Every charge still waits for a quote and an
approval, as described in [approvals.md](approvals.md).

## Commands

| Command | What it does |
|---|---|
| `algohash login` | Sign this terminal in (opens your browser) |
| `algohash setup [agents]` | Add the servers to Claude Code, Codex, Cursor, Gemini CLI |
| `algohash mcp <studio\|team\|voice>` | stdio MCP server for an agent, signed in with this login |
| `algohash status` | Show the login (`--json` for scripts) |
| `algohash logout` | Sign out and revoke this terminal's keys |
| `algohash token <studio\|team\|voice>` | Print a fresh access token. Only when piped, or with `--show` |
| `algohash headers <studio\|team\|voice>` | Print `{"Authorization":"Bearer …"}` for an MCP client's headers helper |

Without a global install, put `npx @algohash/mcp` in front of each command.

Login flags: `--servers studio,team,voice`, `--no-browser`, `--browser`, `--qr`, `--no-qr`, `--no-wait`, `--timeout <sec>`,
`--store auto|keychain|secret-service|file`.

Environment: `ALGOHASH_BASE_URL`, `ALGOHASH_NO_BROWSER=1`, `ALGOHASH_CONFIG_DIR`, `ALGOHASH_CREDENTIALS_FILE`, `NO_COLOR`,
`ALGOHASH_ASCII=1`, `ALGOHASH_QR=full|half` (QR size), `ALGOHASH_BANNER=0` (no big logo), `CI`.

Exit codes: `0` signed in, `1` error, `2` `--no-wait`, `3` denied, `4` expired, `130` Ctrl-C.

## Using the login from code

Access tokens last 24 hours. The CLI refreshes them for you when you call `algohash token` or
`algohash headers`. A login lasts 5 days from the Face ID approval; using it does not extend it.
After that `algohash login` asks for Face ID again (a terminal you approved before also pushes the
request to your phone).

```bash
export ALGOHASH_STUDIO_KEY="$(npx @algohash/mcp token studio)"
```

## Disconnect a terminal

In AlgoHash: **MCP Hub → Connected terminals**. One tap revokes that terminal's keys for both
servers. `algohash logout` does the same from the terminal.

## Errors

| Message | Meaning |
|---|---|
| `authorization_pending` | Still waiting for the phone |
| `slow_down` | Polling too fast, or too many logins from one address. Wait and retry |
| `access_denied` | The owner denied the login, or the account has too many connected terminals |
| `expired_token` | The 10 minutes ran out. Run `algohash login` again |
| `invalid_grant` | The code was used or is unknown, or this terminal was disconnected |
| `invalid_target` | Unknown name in `--servers` |
| this server does not offer terminal login | The server answered 404 for the login endpoints |
| refusing to print a token to the terminal | `token` on a terminal without `--show` |
| not signed in; run: algohash login | No saved login |

On the phone you can see: code not found or expired, too many tries (10 per account per 10
minutes), Face ID cancelled or not verified, and "Add Face ID (a passkey) in Settings → Security
first".
