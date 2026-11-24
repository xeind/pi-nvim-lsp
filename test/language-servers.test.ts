// Integration test against real servers: needs Neovim, nvim-lspconfig and
// the Mason-installed typescript-language-server and lua-language-server.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { exportNeovimLanguageSetup, type NeovimLanguageSetup } from "../src/neovim-export.ts";
import { ServerRegistry } from "../src/server-registry.ts";

process.env.PATH = `${process.env.PATH}:${join(homedir(), ".local/share/nvim/mason/bin")}`;

let setup: NeovimLanguageSetup;
let registry: ServerRegistry;
const project = mkdtempSync(join(tmpdir(), "pi-nvim-lsp-"));

before(async () => {
  setup = await exportNeovimLanguageSetup();
  registry = new ServerRegistry(setup);
  writeFileSync(join(project, "package.json"), '{ "name": "fixture", "type": "module" }');
  writeFileSync(join(project, "tsconfig.json"), '{ "compilerOptions": { "strict": true, "noEmit": true } }');
  writeFileSync(join(project, ".luarc.json"), "{}");
});

after(() => registry.stopAll());

async function diagnostics(file: string, server: string) {
  const match = registry.serversFor(file, project);
  assert.ok(match, `no servers for ${file}`);
  const chosen = match.servers.find((candidate) => candidate.name === server);
  assert.ok(chosen, `${server} does not handle ${file}`);
  const uri = await chosen.sync(file, match.languageId);
  return chosen.diagnosticsFor(uri, 15_000);
}

test("exports the servers from the Neovim configuration", () => {
  assert.ok(setup.servers.ts_ls && setup.servers.lua_ls, "ts_ls and lua_ls exported");
  assert.equal(setup.extensions.ts, "typescript");
  assert.equal(setup.extensions.lua, "lua");
});

test("typescript-language-server reports a type error", async () => {
  const file = join(project, "broken.ts");
  writeFileSync(file, 'const count: number = "three";\nexport { count };\n');
  const found = await diagnostics(file, "ts_ls");
  assert.ok(
    found.some((d) => /not assignable to type 'number'/.test(d.message)),
    JSON.stringify(found),
  );
});

test("lua-language-server applies the Neovim settings", async () => {
  const file = join(project, "init.lua");
  writeFileSync(file, "local here = vim.fn.getcwd()\nprint(here, missing_global_name)\n");
  const found = await diagnostics(file, "lua_ls");
  const messages = found.map((d) => d.message).join("\n");
  assert.match(messages, /missing_global_name/);
  assert.doesNotMatch(messages, /Undefined global `vim`/);
});
