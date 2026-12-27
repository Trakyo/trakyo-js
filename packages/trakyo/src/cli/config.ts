import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** ~/.config/trakyo/config.json (or $XDG_CONFIG_HOME), readable by you only. */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() !== "" ? env.XDG_CONFIG_HOME : join(homedir(), ".config");
  return join(base, "trakyo", "config.json");
}

export interface StoredConfig { apiKey?: string; baseURL?: string }

export async function readConfig(path = configPath()): Promise<StoredConfig> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as StoredConfig;
    return typeof parsed === "object" && parsed ? parsed : {};
  } catch {
    return {};
  }
}

export async function writeConfig(cfg: StoredConfig, path = configPath()): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await chmod(path, 0o600).catch(() => {}); // tighten an old file before the key goes in
  await writeFile(path, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function deleteConfig(path = configPath()): Promise<boolean> {
  try {
    await rm(path);
    return true;
  } catch {
    return false;
  }
}

/** TRAKYO_API_KEY from a dotenv file's text, if set there. */
export function keyFromDotenv(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^[ \t]*(?:export[ \t]+)?TRAKYO_API_KEY[ \t]*=[ \t]*(.*?)[ \t]*$/);
    if (m) {
      const raw = m[1]!;
      // Quoted: the value ends at the closing quote; anything after (a comment) is not part of it.
      const quoted = raw.match(/^(['"])(.*?)\1/);
      // Unquoted: an inline "# comment" is not part of the value (as dotenv reads it).
      const v = (quoted ? quoted[2]! : raw.replace(/\s+#.*$/, "")).trim();
      if (v) return v;
    }
  }
  return undefined;
}

/**
 * Put TRAKYO_API_KEY into a dotenv file's text. An existing value is replaced only with `force`.
 * Returns undefined when the file already has a key and `force` is off.
 */
export function upsertDotenv(text: string, key: string, force: boolean): string | undefined {
  // [ \t], never \s: with the m flag \s would eat the line break before the line (CRLF files).
  const line = /^[ \t]*(?:export[ \t]+)?TRAKYO_API_KEY[ \t]*=.*?(?=\r?$)/gm;
  if (line.test(text)) {
    if (!force) return undefined;
    line.lastIndex = 0;
    // Every TRAKYO_API_KEY line goes; the new key takes the first one's place.
    let first = true;
    return text
      .replace(line, () => (first ? ((first = false), `TRAKYO_API_KEY=${key}`) : "\u0000"))
      .replace(/\u0000\r?\n?/g, "");
  }
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const sep = text === "" || text.endsWith("\n") ? "" : eol;
  return `${text}${sep}TRAKYO_API_KEY=${key}${eol}`;
}

/**
 * Whether a .gitignore's text ignores the file `name` at the repo root. Handles the usual lines
 * (`.env`, `.env*`, `.env*.local`, `/.env.local`, `*.env`) with `*` and `?` globs, and a later `!` line
 * that re-includes it. Not a full gitignore engine: nested paths and `**` are out of scope.
 */
export function gitignoreCovers(text: string, name: string): boolean {
  let ignored = false;
  for (const raw of text.split(/\r?\n/)) {
    let l = raw.trim();
    if (!l || l.startsWith("#")) continue;
    const negate = l.startsWith("!");
    if (negate) l = l.slice(1);
    // A trailing slash matches directories only, never the file; nested paths are out of scope.
    if (l.endsWith("/")) continue;
    l = l.replace(/^\//, "");
    if (l.includes("/")) continue;
    const re = new RegExp("^" + l.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]") + "$");
    if (re.test(name)) ignored = !negate;
  }
  return ignored;
}
