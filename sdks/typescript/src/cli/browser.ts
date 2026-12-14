// Open the approval page in this computer's default browser (like `gcloud auth login`).
// The owner signs in there if needed and approves with Face ID / Touch ID (a passkey).
//
// Rules:
//   * Only a link on the server we asked (same origin as the base URL) is ever opened.
//   * No shell: the URL goes to the opener as one argument, so nothing in it can run as a command.
//   * Not on a remote session (SSH), in CI, on Linux without a display, or when the user said no:
//     the browser would open on another machine, or nowhere. The QR code + link is shown instead.
import { spawn } from "node:child_process";

export interface OpenDecision { open: boolean; why: string }

/** Should login try to open a browser here? `force`: true = --browser, false = --no-browser. */
export function shouldOpenBrowser(o: { force?: boolean; tty: boolean; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform }): OpenDecision {
  const env = o.env || process.env;
  const platform = o.platform || process.platform;
  if (o.force === false) return { open: false, why: "--no-browser" };
  if (env.ALGOHASH_NO_BROWSER === "1" || /^(none|false|0)$/i.test(String(env.BROWSER ?? "x"))) return { open: false, why: "turned off" };
  if (o.force === true) return { open: true, why: "--browser" };
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return { open: false, why: "remote session" };
  if (env.CI) return { open: false, why: "CI" };
  if (!o.tty) return { open: false, why: "not a terminal" };
  if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY && !env.WSL_DISTRO_NAME) return { open: false, why: "no display" };
  return { open: true, why: "" };
}

/** The command that opens `url` in the default browser. Exported for tests. */
export function openerFor(url: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { cmd: string; args: string[] } {
  if (platform === "darwin") return { cmd: "open", args: [url] };
  if (platform === "win32") return { cmd: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
  if (env.WSL_DISTRO_NAME) return { cmd: "wslview", args: [url] };
  // $BROWSER is honoured only as a plain program path (no arguments, no %s templates).
  const b = String(env.BROWSER || "");
  if (b && /^[\w./~+-]+$/.test(b)) return { cmd: b, args: [url] };
  return { cmd: "xdg-open", args: [url] };
}

/** Open `url` (must be on `base`'s origin). Resolves true when the opener started, false otherwise. Never throws. */
export function openBrowser(url: string, base: string): Promise<boolean> {
  let u: URL, b: URL;
  try { u = new URL(url); b = new URL(base); } catch { return Promise.resolve(false); }
  if (u.origin !== b.origin || !/^https?:$/.test(u.protocol)) return Promise.resolve(false);
  const { cmd, args } = openerFor(u.toString());
  return new Promise((resolve) => {
    let done = false;
    const end = (v: boolean) => { if (!done) { done = true; resolve(v); } };
    try {
      const child = spawn(cmd, args, { detached: true, stdio: "ignore", shell: false, windowsHide: true });
      child.once("error", () => end(false));
      child.once("spawn", () => { child.unref(); end(true); });
      // `open` / `xdg-open` exit at once; a non-zero exit before we heard "spawn" = no browser.
      child.once("exit", (code) => end(code === 0));
    } catch { end(false); }
    setTimeout(() => end(false), 3000).unref();
  });
}
