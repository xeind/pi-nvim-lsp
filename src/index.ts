// pi-nvim-lsp: Pi uses the language servers, file types and settings from
// your Neovim configuration. Servers are off until /nvim-lsp on (or
// PI_NVIM_LSP=on); then they start on first use, one per project root, and
// every server Neovim attaches to a file answers for it in Pi too.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import { Type } from "typebox";
import { formatDiagnostic, formatHover, formatLocations, formatSymbols, positionOfSymbol } from "./format.ts";
import type { LanguageServer } from "./language-server.ts";
import { exportNeovimLanguageSetup, type NeovimLanguageSetup } from "./neovim-export.ts";
import { formatWithNeovim } from "./neovim-format.ts";
import { ServerRegistry } from "./server-registry.ts";

const DIAGNOSTICS_TIMEOUT_MS = 8_000;
const EDIT_DIAGNOSTICS_TIMEOUT_MS = 4_000;
const EDIT_DIAGNOSTICS_LIMIT = 10;

/** Mason keeps servers outside PATH; append its bin folder so they start. */
function appendMasonBin(environment: NodeJS.ProcessEnv): void {
  const dataHome = environment.XDG_DATA_HOME || join(homedir(), ".local", "share");
  const masonBin = join(environment.MASON || join(dataHome, environment.NVIM_APPNAME || "nvim", "mason"), "bin");
  const entries = (environment.PATH ?? "").split(delimiter).filter(Boolean);
  if (!entries.includes(masonBin)) environment.PATH = [...entries, masonBin].join(delimiter);
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: {} });

export default function (pi: ExtensionAPI) {
  appendMasonBin(process.env);
  // Each session runs its own servers, so many sessions multiply their memory.
  let serversOn = process.env.PI_NVIM_LSP === "on";
  let registry: ServerRegistry | undefined;
  let loading: Promise<ServerRegistry> | undefined;
  let loadError: string | undefined;

  const stopServers = async () => {
    await registry?.stopAll();
    registry = undefined;
    loading = undefined;
  };

  const load = (): Promise<ServerRegistry> => {
    if (!serversOn) return Promise.reject(new Error("Language servers are off in this session. Run /nvim-lsp on to start them."));
    loading ??= exportNeovimLanguageSetup()
      .then((setup: NeovimLanguageSetup) => {
        registry = new ServerRegistry(setup);
        loadError = undefined;
        return registry;
      })
      .catch((error: Error) => {
        loading = undefined;
        loadError = error.message;
        throw new Error(`pi-nvim-lsp could not read the Neovim configuration: ${error.message}`);
      });
    return loading;
  };

  const absolute = (path: string, cwd: string) => (isAbsolute(path) ? path : resolve(cwd, path.replace(/^@/, "")));

  /** Syncs the file with every server for it; skips servers that fail to start. */
  async function syncFile(path: string, cwd: string) {
    const match = (await load()).serversFor(path, cwd);
    if (!match || match.servers.length === 0) return undefined;
    const synced: Array<{ server: LanguageServer; uri: string }> = [];
    const failures: string[] = [];
    await Promise.all(
      match.servers.map(async (server) => {
        try {
          synced.push({ server, uri: await server.sync(path, match.languageId) });
        } catch (error) {
          failures.push(`${server.name}: ${(error as Error).message}`);
        }
      }),
    );
    return { synced, failures };
  }

  async function diagnosticLines(path: string, cwd: string, timeoutMs: number, errorsOnly: boolean) {
    const result = await syncFile(path, cwd);
    if (!result) return undefined;
    const shown = relative(cwd, path) || path;
    const lines: string[] = [];
    await Promise.all(
      result.synced.map(async ({ server, uri }) => {
        for (const diagnostic of await server.diagnosticsFor(uri, timeoutMs)) {
          if (errorsOnly && (diagnostic.severity ?? 1) !== 1) continue;
          lines.push(formatDiagnostic(shown, diagnostic, server.name));
        }
      }),
    );
    const sortKey = (line: string) => line.split(" ")[0]!.split(":").slice(1).map(Number);
    lines.sort((a, b) => {
      const [la = 0, ca = 0] = sortKey(a);
      const [lb = 0, cb = 0] = sortKey(b);
      return la - lb || ca - cb;
    });
    return { lines, failures: result.failures };
  }

  /** Asks each server for the file in turn and returns the first non-empty answer. */
  async function positionRequest(
    method: string,
    params: { path: string; line?: number; character?: number; symbol?: string },
    cwd: string,
    extra: Record<string, unknown> = {},
  ): Promise<{ result: unknown; server: string } | string> {
    const path = absolute(params.path, cwd);
    let position: { line: number; character: number } | undefined;
    if (params.symbol) {
      position = positionOfSymbol(await readFile(path, "utf8"), params.symbol);
      if (!position) return `"${params.symbol}" does not appear in ${params.path}.`;
    } else if (params.line !== undefined && params.character !== undefined) {
      position = { line: params.line - 1, character: params.character - 1 };
    } else {
      return "Give either symbol, or line and character.";
    }
    const synced = await syncFile(path, cwd);
    if (!synced) return `No Neovim language server handles ${params.path}.`;
    for (const { server, uri } of synced.synced) {
      try {
        const result = await server.request(method, { textDocument: { uri }, position, ...extra });
        if (result && (!Array.isArray(result) || result.length > 0)) return { result, server: server.name };
      } catch {
        // This server does not support the request; try the next one.
      }
    }
    return `No server returned a result for ${params.path} at line ${position.line + 1}, column ${position.character + 1}.`;
  }

  const fileParameter = Type.String({ description: "File path, absolute or relative to the working directory" });
  const positionParameters = {
    path: fileParameter,
    symbol: Type.Optional(Type.String({ description: "Name to look up; its first whole-word match in the file is used" })),
    line: Type.Optional(Type.Number({ description: "1-based line, used when symbol is not given" })),
    character: Type.Optional(Type.Number({ description: "1-based column, used when symbol is not given" })),
  };

  pi.registerTool({
    name: "lsp_diagnostics",
    label: "LSP diagnostics",
    description:
      "Errors and warnings for a file from every language server Neovim attaches to it (for example ts_ls and eslint together). Reads the file from disk.",
    parameters: Type.Object({ path: fileParameter }),
    async execute(_id, params, _signal, _update, ctx) {
      const path = absolute(params.path, ctx.cwd);
      const found = await diagnosticLines(path, ctx.cwd, DIAGNOSTICS_TIMEOUT_MS, false);
      if (!found) return text(`No Neovim language server handles ${params.path}.`);
      const failures = found.failures.length ? `\nNot started: ${found.failures.join("; ")}` : "";
      return text((found.lines.length ? found.lines.join("\n") : `${params.path}: no diagnostics.`) + failures);
    },
  });

  pi.registerTool({
    name: "lsp_hover",
    label: "LSP hover",
    description: "Type and documentation for a symbol in a file, from the Neovim-configured language servers.",
    parameters: Type.Object(positionParameters),
    async execute(_id, params, _signal, _update, ctx) {
      const answer = await positionRequest("textDocument/hover", params, ctx.cwd);
      return text(typeof answer === "string" ? answer : formatHover(answer.result) || "No hover information.");
    },
  });

  pi.registerTool({
    name: "lsp_definition",
    label: "LSP definition",
    description: "Where a symbol is defined, as path:line:column.",
    parameters: Type.Object(positionParameters),
    async execute(_id, params, _signal, _update, ctx) {
      const answer = await positionRequest("textDocument/definition", params, ctx.cwd);
      return text(typeof answer === "string" ? answer : formatLocations(answer.result, ctx.cwd).join("\n"));
    },
  });

  pi.registerTool({
    name: "lsp_references",
    label: "LSP references",
    description: "Every reference to a symbol across the project, as path:line:column.",
    parameters: Type.Object(positionParameters),
    async execute(_id, params, _signal, _update, ctx) {
      const answer = await positionRequest("textDocument/references", params, ctx.cwd, {
        context: { includeDeclaration: true },
      });
      if (typeof answer === "string") return text(answer);
      const lines = formatLocations(answer.result, ctx.cwd);
      return text(`${lines.length} reference(s):\n${lines.join("\n")}`);
    },
  });

  pi.registerTool({
    name: "lsp_symbols",
    label: "LSP symbols",
    description: "Outline of a file: classes, functions, variables and their lines.",
    parameters: Type.Object({ path: fileParameter }),
    async execute(_id, params, _signal, _update, ctx) {
      const path = absolute(params.path, ctx.cwd);
      const synced = await syncFile(path, ctx.cwd);
      if (!synced) return text(`No Neovim language server handles ${params.path}.`);
      for (const { server, uri } of synced.synced) {
        try {
          const result = await server.request("textDocument/documentSymbol", { textDocument: { uri } });
          const lines = formatSymbols(result);
          if (lines.length) return text(lines.join("\n"));
        } catch {
          // Try the next server.
        }
      }
      return text(`No symbols found in ${params.path}.`);
    },
  });

  pi.registerTool({
    name: "nvim_format",
    label: "Neovim format",
    description:
      "Format files with the formatters the user's Neovim runs (conform.nvim: prettierd, stylua, black and so on) and save them. Pass every file to format in one call. Changes files on disk: re-read a formatted file before editing it again.",
    parameters: Type.Object({ paths: Type.Array(fileParameter, { description: "Files to format", minItems: 1 }) }),
    async execute(_id, params, _signal, _update, ctx) {
      const paths = params.paths.map((path) => absolute(path, ctx.cwd));
      let results;
      try {
        results = await formatWithNeovim(paths);
      } catch (error) {
        return text(`Not formatted: ${(error as Error).message}`);
      }
      const shown = (path: string) => relative(ctx.cwd, path) || path;
      const lines = results.map((result) => {
        const by = result.formatters.length ? ` (${result.formatters.join(", ")})` : "";
        if (result.error && !result.changed) return `${shown(result.path)}: not formatted, ${result.error}`;
        return `${shown(result.path)}: ${result.changed ? "formatted" : "already formatted"}${by}${result.error ? `; ${result.error}` : ""}`;
      });
      const changed = results.filter((result) => result.changed);
      if (changed.length) lines.push(`\nRe-read ${changed.length === 1 ? "this file" : "these files"} before editing: the text changed.`);
      for (const result of changed) {
        const found = await diagnosticLines(result.path, ctx.cwd, EDIT_DIAGNOSTICS_TIMEOUT_MS, true).catch(() => undefined);
        if (found?.lines.length) lines.push(`\nLanguage server errors in ${shown(result.path)}:\n${found.lines.slice(0, EDIT_DIAGNOSTICS_LIMIT).join("\n")}`);
      }
      return text(lines.join("\n"));
    },
  });

  // After an edit or write, add the file's errors to the result so the
  // model sees a broken build at once. Errors only, at most ten lines.
  pi.on("tool_result", async (event, ctx) => {
    if (event.isError || !/(^|__)(edit|write)$/.test(event.toolName)) return undefined;
    const raw = (event.input as { path?: unknown }).path;
    if (typeof raw !== "string") return undefined;
    let found;
    try {
      found = await diagnosticLines(absolute(raw, ctx.cwd), ctx.cwd, EDIT_DIAGNOSTICS_TIMEOUT_MS, true);
    } catch {
      return undefined;
    }
    if (!found || found.lines.length === 0) return undefined;
    const shown = found.lines.slice(0, EDIT_DIAGNOSTICS_LIMIT);
    const more = found.lines.length > shown.length ? `\n… ${found.lines.length - shown.length} more` : "";
    return {
      content: [...event.content, { type: "text" as const, text: `\nLanguage server errors after this change:\n${shown.join("\n")}${more}` }],
    };
  });

  pi.registerCommand("nvim-lsp", {
    description:
      "Language servers for this session: /nvim-lsp on, /nvim-lsp off, /nvim-lsp refresh re-reads the Neovim configuration; no argument shows them",
    handler: async (args, ctx) => {
      const action = args?.trim();
      if (action === "on") serversOn = true;
      if (action === "off") {
        serversOn = false;
        await stopServers();
        ctx.ui.notify("Language servers off in this session; running ones stopped.", "info");
        return;
      }
      if (action === "refresh") await stopServers();
      if (!serversOn) {
        ctx.ui.notify("Language servers are off in this session. Run /nvim-lsp on to start them.", "info");
        return;
      }
      try {
        const current = await load();
        const running = current.runningServers().map((server) => `${server.name} (${server.root})`);
        ctx.ui.notify(
          `Servers from Neovim: ${current.serverNames().join(", ")}\nRunning: ${running.join(", ") || "none"}`,
          "info",
        );
      } catch {
        ctx.ui.notify(loadError ?? "pi-nvim-lsp could not read the Neovim configuration", "warning");
      }
    },
  });

  pi.on("session_shutdown", stopServers);
}
