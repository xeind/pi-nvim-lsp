// nvim_format against small Neovim configurations in their own XDG folders. conform.nvim comes from
// the author's lazy.nvim folder; the formatter is `tr`, which turns text into upper case.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { formatWithNeovim } from "../src/neovim-format.ts";

const CONFORM = join(homedir(), ".local/share/nvim/lazy/conform.nvim");
const skipReason = existsSync(CONFORM) ? undefined : "conform.nvim is not installed where lazy.nvim puts it";

/** A fresh XDG home whose init.lua is `init`, plus a folder for the files to format. */
function neovimHome(init: string): { environment: NodeJS.ProcessEnv; folder: string } {
  const home = mkdtempSync(join(tmpdir(), "pi-nvim-lsp-format-home-"));
  mkdirSync(join(home, "config", "nvim"), { recursive: true });
  writeFileSync(join(home, "config", "nvim", "init.lua"), init);
  mkdirSync(join(home, "files"));
  return {
    folder: join(home, "files"),
    environment: {
      ...process.env,
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_DATA_HOME: join(home, "data"),
      XDG_STATE_HOME: join(home, "state"),
      XDG_CACHE_HOME: join(home, "cache"),
      NVIM_APPNAME: "",
    },
  };
}

const conformWithUpper = (extra = "") => `vim.opt.runtimepath:prepend(${JSON.stringify(CONFORM)})
require("conform").setup({
  formatters = { upper = { command = "tr", args = { "a-z", "A-Z" }, stdin = true } },
  formatters_by_ft = { text = { "upper" }, lua = { "stylua_missing_here" } },
})
${extra}`;

test("formats with the configured formatter and saves only files it changed", { skip: skipReason }, async () => {
  const { environment, folder } = neovimHome(conformWithUpper());
  writeFileSync(join(folder, "a.txt"), "hello there\n");
  writeFileSync(join(folder, "b.txt"), "ALREADY UPPER\n");
  const [a, b] = await formatWithNeovim([join(folder, "a.txt"), join(folder, "b.txt")], environment);
  assert.deepEqual(a, { path: join(folder, "a.txt"), changed: true, formatters: ["upper"] });
  assert.equal(readFileSync(join(folder, "a.txt"), "utf8"), "HELLO THERE\n");
  assert.equal(b?.changed, false);
  assert.equal(b?.error, undefined);
});

test("names a configured formatter that is not installed, and a filetype with none", { skip: skipReason }, async () => {
  const { environment, folder } = neovimHome(conformWithUpper());
  writeFileSync(join(folder, "init.lua"), "local x=1\n");
  writeFileSync(join(folder, "data.csv"), "a,b\n");
  const [lua, csv] = await formatWithNeovim([join(folder, "init.lua"), join(folder, "data.csv")], environment);
  assert.equal(lua?.error, "configured for lua but not installed: stylua_missing_here");
  assert.match(csv?.error ?? "", /^no formatter is configured for filetype csv/);
  assert.equal(readFileSync(join(folder, "init.lua"), "utf8"), "local x=1\n");
});

test("a failing file-open hook does not stop formatting", { skip: skipReason }, async () => {
  const { environment, folder } = neovimHome(conformWithUpper(`vim.api.nvim_create_autocmd("BufReadPost", { callback = function() error("broken hook") end })`));
  writeFileSync(join(folder, "a.txt"), "quiet\n");
  const [a] = await formatWithNeovim([join(folder, "a.txt")], environment);
  assert.equal(a?.changed, true);
});

test("git may read but not fetch, and installers may not start", { skip: skipReason }, async () => {
  const marker = join(mkdtempSync(join(tmpdir(), "pi-nvim-lsp-format-marker-")), "spawns");
  const { environment, folder } = neovimHome(
    conformWithUpper(`local function try(cmd) return tostring((pcall(vim.system, cmd))) end
local file = io.open(${JSON.stringify(marker)}, "w")
file:write(try({ "git", "--version" }), " ", try({ "git", "-c", "x=y", "fetch" }), " ", try({ "npm", "install" }))
file:close()`),
  );
  writeFileSync(join(folder, "a.txt"), "x\n");
  await formatWithNeovim([join(folder, "a.txt")], environment);
  assert.equal(readFileSync(marker, "utf8"), "true false false");
});

test("a configuration without conform.nvim says so", async () => {
  const { environment, folder } = neovimHome("");
  writeFileSync(join(folder, "a.txt"), "x\n");
  await assert.rejects(formatWithNeovim([join(folder, "a.txt")], environment), /no conform\.nvim/);
});
