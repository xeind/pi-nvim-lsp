import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { LanguageServer } from "../src/language-server.ts";

const STUB = fileURLToPath(new URL("./stub-server.mjs", import.meta.url));
const project = mkdtempSync(join(tmpdir(), "pi-nvim-lsp-wait-"));
const file = join(project, "a.ts");
writeFileSync(file, "x\n");

function stubServer(t: TestContext, ...args: string[]) {
  const server = new LanguageServer(args[0]!, project, {
    cmd: [process.execPath, STUB, ...args],
    filetypes: ["typescript"],
    root_markers: [],
    settings: {},
    init_options: {},
  });
  t.after(() => server.stop());
  return async (timeoutMs: number) => {
    const uri = await server.sync(file, "typescript");
    const started = performance.now();
    const found = await server.diagnosticsFor(uri, timeoutMs);
    return { messages: found.map((d) => d.message), waited: performance.now() - started };
  };
}

test("a server that answers diagnostic requests is asked, not waited for", async (t) => {
  const { messages, waited } = await stubServer(t, "answer")(3_000);
  assert.deepEqual(messages, ["reported by answer"]);
  assert.ok(waited < 1_000, `waited ${waited} ms`);
});

test("a server that never answers its diagnostic request holds up no longer than the limit", async (t) => {
  const { messages, waited } = await stubServer(t, "stall")(500);
  assert.deepEqual(messages, []);
  assert.ok(waited < 1_500, `waited ${waited} ms`);
});

test("a server that offers diagnostic requests but refuses them is waited for", async (t) => {
  assert.deepEqual((await stubServer(t, "refuse", "200")(3_000)).messages, ["reported by refuse"]);
});

test("a silent server gets one full wait, then the quiet time", async (t) => {
  const diagnostics = stubServer(t, "silent");
  assert.ok((await diagnostics(1_500)).waited >= 1_500);
  const { waited } = await diagnostics(1_500);
  assert.ok(waited < 1_000, `waited ${waited} ms`);
});

test("a wait longer than the silence so far is honoured, and catches a slow first report", async (t) => {
  const diagnostics = stubServer(t, "publish", "1500");
  assert.deepEqual((await diagnostics(500)).messages, []);
  assert.deepEqual((await diagnostics(5_000)).messages, ["reported by publish"]);
});
