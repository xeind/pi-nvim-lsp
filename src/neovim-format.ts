// Formats files with the user's Neovim: one headless Neovim for the whole batch runs
// export/format_files.lua, which formats each file with conform.nvim and saves the ones it changed.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const FORMAT_SCRIPT = new URL("../export/format_files.lua", import.meta.url).pathname;

export interface FormatResult {
  path: string;
  /** True when a formatter changed the file and it was saved. */
  changed: boolean;
  /** The formatters conform ran, in order. */
  formatters: string[];
  error?: string;
}

/** Formats `paths` (absolute) and reports each one. Throws when the configuration has no conform.nvim. */
export async function formatWithNeovim(paths: string[], environment: NodeJS.ProcessEnv = process.env): Promise<FormatResult[]> {
  const folder = await mkdtemp(join(tmpdir(), "pi-nvim-lsp-format-"));
  const output = join(folder, "report.json");
  try {
    await execFileAsync("nvim", ["--headless", "-i", "NONE", "--cmd", "lua dofile(vim.env.PI_NVIM_LSP_FORMAT_SCRIPT)"], {
      timeout: 60_000,
      env: {
        ...environment,
        PI_NVIM_LSP_FORMAT_SCRIPT: FORMAT_SCRIPT,
        PI_NVIM_LSP_FORMAT_OUT: output,
        PI_NVIM_LSP_FORMAT_FILES: JSON.stringify(paths),
      },
      maxBuffer: 4 * 1024 * 1024,
    });
    const report = JSON.parse(await readFile(output, "utf8")) as { results?: FormatResult[]; error?: string };
    if (report.error) throw new Error(report.error);
    return report.results ?? [];
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
