-- Prints the language servers Neovim is configured with, as JSON:
--   { servers = { <name> = { cmd, filetypes, root_markers, settings, init_options } },
--     extensions = { <extension> = <filetype> } }
--
-- Run with: nvim --headless --clean -l export_neovim_language_servers.lua <config dir>
-- --clean starts no plugin manager, so no plugin update or lockfile write
-- can happen. The script reads server definitions from nvim-lspconfig's
-- lsp/*.lua files and the user's overrides from vim.g.lsp_servers, which
-- <config dir>/lua/plugins/lsp.lua sets when it loads.
local config_dir = arg[1] or vim.fn.expand("~/.config/nvim")
local data_dir = vim.fn.stdpath("data")
vim.opt.runtimepath:prepend(data_dir .. "/lazy/nvim-lspconfig")
vim.opt.runtimepath:append(config_dir)

dofile(config_dir .. "/lua/plugins/lsp.lua")
local user_servers = vim.g.lsp_servers or {}
local names = vim.tbl_keys(user_servers)
if vim.fn.executable("nu") == 1 then table.insert(names, "nushell") end
table.sort(names)

local function plain(value)
  local kind = type(value)
  if kind == "function" or kind == "userdata" or kind == "thread" then return nil end
  if kind ~= "table" then return value end
  local result = {}
  for key, item in pairs(value) do result[key] = plain(item) end
  return result
end

-- Some nvim-lspconfig configs set cmd to a function that calls
-- vim.lsp.rpc.start(cmd, ...). Call it with a stub that records cmd. With no
-- root_dir, configs that prefer a project's node_modules/.bin copy report
-- their default command.
local function command_of(resolved)
  if type(resolved.cmd) == "table" then return resolved.cmd end
  if type(resolved.cmd) ~= "function" then return nil end
  local recorded
  local original = vim.lsp.rpc.start
  vim.lsp.rpc.start = function(cmd)
    recorded = cmd
    error("recorded")
  end
  pcall(resolved.cmd, {}, {})
  vim.lsp.rpc.start = original
  return type(recorded) == "table" and recorded or nil
end

local servers, filetypes_in_use = {}, {}
for _, name in ipairs(names) do
  local user = vim.deepcopy(user_servers[name] or {})
  user.mason = nil
  vim.lsp.config(name, plain(user))
  local resolved = vim.lsp.config[name]
  local cmd = resolved and command_of(resolved)
  if cmd then
    servers[name] = {
      cmd = cmd,
      filetypes = resolved.filetypes or {},
      root_markers = plain(resolved.root_markers) or {},
      settings = plain(resolved.settings) or vim.empty_dict(),
      init_options = plain(resolved.init_options) or vim.empty_dict(),
    }
    for _, filetype in ipairs(resolved.filetypes or {}) do filetypes_in_use[filetype] = true end
  end
end

-- Neovim has no public extension -> filetype table, so ask vim.filetype.match
-- about common extensions and keep the ones a configured server handles.
local candidates = {
  "astro", "bash", "c", "cc", "cjs", "cpp", "cs", "css", "cts", "cxx", "fish", "go", "h", "hpp", "htm",
  "html", "java", "js", "json", "jsonc", "jsx", "less", "lua", "m", "markdown", "md", "mdx", "mjs", "mm",
  "mts", "nu", "php", "prisma", "py", "pyi", "rb", "rs", "sass", "scss", "sh", "sql", "svelte", "swift",
  "toml", "ts", "tsx", "vue", "yaml", "yml", "zig", "zsh",
}
local extensions = {}
for _, extension in ipairs(candidates) do
  local filetype = vim.filetype.match({ filename = "file." .. extension })
  if filetype and filetypes_in_use[filetype] then extensions[extension] = filetype end
end

io.stdout:write(vim.json.encode({ servers = servers, extensions = extensions }), "\n")
