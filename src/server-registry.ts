// Decides which configured servers handle a file and in which workspace
// root, and keeps one running server per (server, root) pair.
import { existsSync } from "node:fs";
import { dirname, extname, join, parse } from "node:path";
import { LanguageServer } from "./language-server.ts";
import type { NeovimLanguageSetup } from "./neovim-export.ts";

export function filetypeOf(path: string, setup: NeovimLanguageSetup): string | undefined {
  return setup.extensions[extname(path).slice(1).toLowerCase()];
}

/**
 * The nearest folder above the file that holds one of the root markers, as
 * Neovim's vim.fs.root does. A nested array lists markers of equal priority;
 * earlier entries win over later ones. Falls back to the given folder.
 */
export function findRoot(path: string, markers: Array<string | string[]>, fallback: string): string {
  for (const group of markers) {
    const names = Array.isArray(group) ? group : [group];
    for (let folder = dirname(path); ; folder = dirname(folder)) {
      if (names.some((name) => existsSync(join(folder, name)))) return folder;
      if (folder === parse(folder).root) break;
    }
  }
  return fallback;
}

export class ServerRegistry {
  private setup: NeovimLanguageSetup;
  private readonly running = new Map<string, LanguageServer>();

  constructor(setup: NeovimLanguageSetup) {
    this.setup = setup;
  }

  replaceSetup(setup: NeovimLanguageSetup): Promise<void> {
    this.setup = setup;
    return this.stopAll();
  }

  serverNames(): string[] {
    return Object.keys(this.setup.servers).sort();
  }

  /** Every configured server for the file, started lazily, with the file's language ID. */
  serversFor(path: string, fallbackRoot: string): { languageId: string; servers: LanguageServer[] } | undefined {
    const filetype = filetypeOf(path, this.setup);
    if (!filetype) return undefined;
    const servers: LanguageServer[] = [];
    for (const [name, definition] of Object.entries(this.setup.servers)) {
      if (!definition.filetypes.includes(filetype)) continue;
      const root = findRoot(path, definition.root_markers, fallbackRoot);
      const key = `${name}\0${root}`;
      let server = this.running.get(key);
      if (!server) {
        server = new LanguageServer(name, root, definition);
        this.running.set(key, server);
      }
      servers.push(server);
    }
    return { languageId: filetype, servers };
  }

  runningServers(): LanguageServer[] {
    return [...this.running.values()];
  }

  async stopAll(): Promise<void> {
    const servers = [...this.running.values()];
    this.running.clear();
    await Promise.all(servers.map((server) => server.stop()));
  }
}
