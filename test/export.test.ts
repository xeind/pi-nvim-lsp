// The export against small Neovim configurations unlike the author's: each runs in its own
// XDG folders, so no installed plugin or setting leaks in. Needs Neovim 0.11+.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { exportNeovimLanguageSetup } from "../src/neovim-export.ts";

/** A fresh XDG home holding `files` (paths relative to the Neovim config folder). */
function neovimHome(files: Record<string, string>): NodeJS.ProcessEnv {
  const home = mkdtempSync(join(tmpdir(), "pi-nvim-lsp-home-"));
  for (const [path, text] of Object.entries(files)) {
    const full = join(home, "config", "nvim", path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, text);
  }
  return {
    ...process.env,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_STATE_HOME: join(home, "state"),
    XDG_CACHE_HOME: join(home, "cache"),
    NVIM_APPNAME: "",
  };
}

test("a bare init.lua with vim.lsp.config and vim.lsp.enable", async () => {
  const setup = await exportNeovimLanguageSetup(
    neovimHome({
      "init.lua": `vim.lsp.config("plain_ls", { cmd = { "plain-ls", "--stdio" }, filetypes = { "lua" }, root_markers = { "stylua.toml" }, settings = { plain = { level = 2 } } })
vim.lsp.enable("plain_ls")`,
    }),
  );
  assert.deepEqual(Object.keys(setup.servers), ["plain_ls"]);
  assert.deepEqual(setup.servers.plain_ls?.cmd, ["plain-ls", "--stdio"]);
  assert.deepEqual(setup.servers.plain_ls?.settings, { plain: { level: 2 } });
  assert.deepEqual(setup.servers.plain_ls?.root_markers, ["stylua.toml"]);
  assert.equal(setup.extensions.lua, "lua");
});

test("a server defined in an lsp/*.lua file", async () => {
  const setup = await exportNeovimLanguageSetup(
    neovimHome({
      "lsp/file_ls.lua": `return { cmd = { "file-ls" }, filetypes = { "python" } }`,
      "init.lua": `vim.lsp.enable("file_ls")`,
    }),
  );
  assert.deepEqual(setup.servers.file_ls?.cmd, ["file-ls"]);
  assert.equal(setup.extensions.py, "python");
});

test("a server enabled only once a file opens, as lazy-loaded plugins do", async () => {
  const setup = await exportNeovimLanguageSetup(
    neovimHome({
      "init.lua": `vim.api.nvim_create_autocmd("BufReadPre", { once = true, callback = function()
  vim.lsp.config("late_ls", { cmd = { "late-ls" }, filetypes = { "sh" } })
  vim.lsp.enable("late_ls")
end })`,
    }),
  );
  assert.deepEqual(setup.servers.late_ls?.cmd, ["late-ls"]);
  assert.equal(setup.filenames[".bashrc"], "sh");
});

test("nvim-lspconfig's older setup{} framework", async (t) => {
  const lspconfig = join(homedir(), ".local/share/nvim/lazy/nvim-lspconfig");
  if (!existsSync(lspconfig)) return t.skip("nvim-lspconfig is not installed where lazy.nvim puts it");
  const setup = await exportNeovimLanguageSetup(
    neovimHome({
      "init.lua": `vim.opt.runtimepath:prepend(${JSON.stringify(lspconfig)})
vim.deprecate = function() end
require("lspconfig").pyright.setup({ settings = { python = { analysis = { typeCheckingMode = "strict" } } } })`,
    }),
  );
  assert.ok(setup.servers.pyright, `pyright exported; got ${Object.keys(setup.servers).join(", ") || "none"}`);
  assert.equal(setup.servers.pyright?.cmd[0], "pyright-langserver");
  // The user's setting, merged over nvim-lspconfig's defaults for pyright.
  const analysis = (setup.servers.pyright?.settings as { python?: { analysis?: Record<string, unknown> } }).python?.analysis;
  assert.equal(analysis?.typeCheckingMode, "strict");
});

test("no process starts during the export, so plugin managers and Mason install nothing", async () => {
  const marker = join(mkdtempSync(join(tmpdir(), "pi-nvim-lsp-marker-")), "spawned");
  const setup = await exportNeovimLanguageSetup(
    neovimHome({
      "init.lua": `pcall(vim.system, { "touch", ${JSON.stringify(marker)} })
pcall(vim.fn.jobstart, { "touch", ${JSON.stringify(marker)} })
vim.lsp.config("guarded_ls", { cmd = { "guarded-ls" }, filetypes = { "lua" } })
vim.lsp.enable("guarded_ls")`,
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(existsSync(marker), false, "the configuration started a process");
  assert.ok(setup.servers.guarded_ls);
});

test("a configuration with an error still exports what it set up before the error", async () => {
  const setup = await exportNeovimLanguageSetup(
    neovimHome({
      "init.lua": `vim.lsp.config("early_ls", { cmd = { "early-ls" }, filetypes = { "lua" } })
vim.lsp.enable("early_ls")
error("broken line in the user's configuration")`,
    }),
  );
  assert.ok(setup.servers.early_ls);
});
