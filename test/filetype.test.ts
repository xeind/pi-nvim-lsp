import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { NeovimLanguageSetup } from "../src/neovim-export.ts";
import { filetypeOf } from "../src/server-registry.ts";

const setup = { servers: {}, extensions: { sh: "sh", ts: "typescript" } } as unknown as NeovimLanguageSetup;
const folder = mkdtempSync(join(tmpdir(), "pi-nvim-lsp-filetype-"));
const script = (name: string, firstLine: string) => {
  const path = join(folder, name);
  writeFileSync(path, `${firstLine}\necho hi\n`);
  return path;
};

test("a .sh file follows its #! line, as in Neovim", () => {
  assert.equal(filetypeOf(script("a.sh", "#!/bin/zsh"), setup), "zsh");
  assert.equal(filetypeOf(script("b.sh", "#!/usr/bin/env -S zsh -f"), setup), "zsh");
  assert.equal(filetypeOf(script("c.sh", "#!/bin/bash"), setup), "sh");
  assert.equal(filetypeOf(script("d.sh", "echo no shebang"), setup), "sh");
});

test("other files and missing files go by extension", () => {
  assert.equal(filetypeOf(script("e.ts", "#!/bin/zsh"), setup), "typescript");
  assert.equal(filetypeOf(join(folder, "missing.sh"), setup), "sh");
});
