// Reads the language server setup from Neovim by running
// export/export_neovim_language_servers.lua in a headless, plugin-free Neovim.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ServerDefinition {
  cmd: string[];
  filetypes: string[];
  /** Neovim root markers; a nested array lists markers of equal priority. */
  root_markers: Array<string | string[]>;
  settings: Record<string, unknown>;
  init_options: Record<string, unknown>;
}

export interface NeovimLanguageSetup {
  servers: Record<string, ServerDefinition>;
  /** File extension without the dot -> Neovim filetype. */
  extensions: Record<string, string>;
}

const EXPORT_SCRIPT = new URL("../export/export_neovim_language_servers.lua", import.meta.url).pathname;

export function neovimConfigDirectory(environment: NodeJS.ProcessEnv): string {
  const configHome = environment.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(configHome, environment.NVIM_APPNAME || "nvim");
}

export function parseExport(text: string): NeovimLanguageSetup {
  const parsed = JSON.parse(text) as Partial<NeovimLanguageSetup>;
  return { servers: parsed.servers ?? {}, extensions: parsed.extensions ?? {} };
}

export async function exportNeovimLanguageSetup(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<NeovimLanguageSetup> {
  const { stdout } = await execFileAsync(
    "nvim",
    ["--headless", "--clean", "-l", EXPORT_SCRIPT, neovimConfigDirectory(environment)],
    { timeout: 30_000, env: environment, maxBuffer: 4 * 1024 * 1024 },
  );
  return parseExport(stdout);
}
