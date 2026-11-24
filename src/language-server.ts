// One running language server for one workspace root: starts the process,
// initializes it with the user's settings, keeps open files in sync and
// collects the diagnostics it publishes.
import { type ChildProcess, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import rpc from "vscode-jsonrpc/node.js";
import type { ServerDefinition } from "./neovim-export.ts";

export interface Diagnostic {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
}

/** Value of a dotted section such as "Lua.diagnostics" in the settings tree. */
export function settingsSection(settings: Record<string, unknown>, section: string | undefined): unknown {
  if (!section) return settings;
  let value: unknown = settings;
  for (const key of section.split(".")) {
    if (value === null || typeof value !== "object") return null;
    value = (value as Record<string, unknown>)[key];
  }
  return value ?? null;
}

const DIAGNOSTICS_QUIET_MS = 400;

export class LanguageServer {
  readonly name: string;
  readonly root: string;
  private readonly definition: ServerDefinition;
  private process: ChildProcess | undefined;
  private connection: rpc.MessageConnection | undefined;
  private ready: Promise<void> | undefined;
  private readonly versions = new Map<string, number>();
  private readonly diagnostics = new Map<string, Diagnostic[]>();
  private readonly lastSync = new Map<string, number>();
  private readonly lastPublish = new Map<string, number>();
  private stderr = "";

  constructor(name: string, root: string, definition: ServerDefinition) {
    this.name = name;
    this.root = root;
    this.definition = definition;
  }

  start(): Promise<void> {
    this.ready ??= this.initialize();
    return this.ready;
  }

  private async initialize(): Promise<void> {
    const [command, ...args] = this.definition.cmd;
    if (!command) throw new Error(`${this.name}: empty command`);
    const child = spawn(command, args, { cwd: this.root, env: process.env, stdio: ["pipe", "pipe", "pipe"] });
    this.process = child;
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", (error) => reject(new Error(`${this.name}: cannot start ${command}: ${error.message}`)));
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-4000);
    });

    const connection = rpc.createMessageConnection(
      new rpc.StreamMessageReader(child.stdout!),
      new rpc.StreamMessageWriter(child.stdin!),
    );
    this.connection = connection;
    const settings = this.definition.settings;
    connection.onRequest("workspace/configuration", (params: { items: Array<{ section?: string }> }) =>
      params.items.map((item) => settingsSection(settings, item.section)),
    );
    connection.onRequest("workspace/workspaceFolders", () => [
      { uri: pathToFileURL(this.root).href, name: this.root },
    ]);
    connection.onRequest("client/registerCapability", () => null);
    connection.onRequest("client/unregisterCapability", () => null);
    connection.onRequest("window/workDoneProgress/create", () => null);
    connection.onRequest("window/showMessageRequest", () => null);
    connection.onNotification(
      "textDocument/publishDiagnostics",
      (params: { uri: string; diagnostics: Diagnostic[] }) => {
        this.diagnostics.set(params.uri, params.diagnostics);
        this.lastPublish.set(params.uri, Date.now());
      },
    );
    connection.listen();

    const rootUri = pathToFileURL(this.root).href;
    await connection.sendRequest("initialize", {
      processId: process.pid,
      rootUri,
      rootPath: this.root,
      workspaceFolders: [{ uri: rootUri, name: this.root }],
      initializationOptions: this.definition.init_options,
      capabilities: {
        workspace: { configuration: true, workspaceFolders: true, didChangeConfiguration: {} },
        textDocument: {
          synchronization: { didSave: true },
          publishDiagnostics: { relatedInformation: false },
          hover: { contentFormat: ["markdown", "plaintext"] },
          definition: {},
          references: {},
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        },
      },
    });
    await connection.sendNotification("initialized", {});
    await connection.sendNotification("workspace/didChangeConfiguration", { settings });
  }

  /** Opens the file, or sends its current content when it is already open. */
  async sync(path: string, languageId: string): Promise<string> {
    await this.start();
    const uri = pathToFileURL(path).href;
    const text = await readFile(path, "utf8");
    const version = (this.versions.get(uri) ?? 0) + 1;
    this.versions.set(uri, version);
    this.lastSync.set(uri, Date.now());
    if (version === 1) {
      await this.connection!.sendNotification("textDocument/didOpen", {
        textDocument: { uri, languageId, version, text },
      });
    } else {
      await this.connection!.sendNotification("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
    }
    return uri;
  }

  /**
   * Diagnostics after the last sync: waits for the server to publish, then
   * for it to go quiet, because some servers publish in several rounds.
   */
  async diagnosticsFor(uri: string, timeoutMs: number): Promise<Diagnostic[]> {
    const deadline = Date.now() + timeoutMs;
    const synced = this.lastSync.get(uri) ?? 0;
    while (Date.now() < deadline) {
      const published = this.lastPublish.get(uri) ?? 0;
      if (published >= synced && Date.now() - published >= DIAGNOSTICS_QUIET_MS) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return this.diagnostics.get(uri) ?? [];
  }

  async request<T>(method: string, params: unknown): Promise<T> {
    await this.start();
    return this.connection!.sendRequest(method, params) as Promise<T>;
  }

  recentErrorOutput(): string {
    return this.stderr.trim();
  }

  async stop(): Promise<void> {
    const connection = this.connection;
    if (connection) {
      try {
        await Promise.race([connection.sendRequest("shutdown"), new Promise((r) => setTimeout(r, 1000))]);
        await connection.sendNotification("exit");
      } catch {
        // The server may already be gone.
      }
      connection.dispose();
    }
    this.process?.kill();
  }
}
