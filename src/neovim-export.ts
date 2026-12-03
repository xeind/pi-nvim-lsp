// Reads the language server setup from Neovim: starts a headless Neovim with the user's own
// configuration and runs export/export_neovim_language_servers.lua in it, which writes what
// Neovim would start to a temporary JSON file.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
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
  /** Whole file name (such as ".zshrc" or "Dockerfile") -> Neovim filetype. */
  filenames: Record<string, string>;
}

const EXPORT_SCRIPT = new URL("../export/export_neovim_language_servers.lua", import.meta.url).pathname;

export function parseExport(text: string): NeovimLanguageSetup {
  const parsed = JSON.parse(text) as Partial<NeovimLanguageSetup> & { error?: string };
  if (parsed.error) throw new Error(parsed.error);
  return { servers: parsed.servers ?? {}, extensions: parsed.extensions ?? {}, filenames: parsed.filenames ?? {} };
}

export async function exportNeovimLanguageSetup(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<NeovimLanguageSetup> {
  const folder = await mkdtemp(join(tmpdir(), "pi-nvim-lsp-export-"));
  const output = join(folder, "setup.json");
  try {
    // -i NONE: the export leaves Neovim's shada (history, marks) untouched.
    await execFileAsync("nvim", ["--headless", "-i", "NONE", "--cmd", "lua dofile(vim.env.PI_NVIM_LSP_EXPORT_SCRIPT)"], {
      timeout: 30_000,
      env: { ...environment, PI_NVIM_LSP_EXPORT_SCRIPT: EXPORT_SCRIPT, PI_NVIM_LSP_EXPORT_OUT: output },
      maxBuffer: 4 * 1024 * 1024,
    });
    return parseExport(await readFile(output, "utf8"));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
