-- Writes the language servers Neovim would start, as JSON, to the file named by
-- $PI_NVIM_LSP_EXPORT_OUT:
--   { servers = { <name> = { cmd, filetypes, root_markers, settings, init_options } },
--     extensions = { <extension> = <filetype> }, filenames = { <file name> = <filetype> } }
--
-- Run with: nvim --headless -i NONE --cmd "lua dofile(vim.env.PI_NVIM_LSP_EXPORT_SCRIPT)"
-- Neovim loads the user's whole configuration, so the export sees whatever it sets up:
-- vim.lsp.config/vim.lsp.enable (Neovim 0.11+), lsp/*.lua files, mason-lspconfig, or
-- nvim-lspconfig's older require("lspconfig").<name>.setup{}. No file layout is assumed.

-- No process starts during the export: a plugin manager would install or update plugins and
-- rewrite its lockfile, and Mason would install servers. vim.system and most plugins spawn
-- through vim.uv.spawn. The guards come first, so nothing below can leave the configuration unguarded.
local function refuse() error("pi-nvim-lsp export: starting processes is disabled") end
vim.uv.spawn = refuse
vim.fn.jobstart = refuse

-- Without its output path, quit before the configuration loads.
local out_path = vim.env.PI_NVIM_LSP_EXPORT_OUT
if not out_path then vim.cmd("cquit 2") end

-- A configuration can test this to skip work that an export does not need.
vim.g.pi_nvim_lsp_export = true

local function plain(value)
  local kind = type(value)
  if kind == "function" or kind == "userdata" or kind == "thread" then return nil end
  if kind ~= "table" then return value end
  local result = {}
  for key, item in pairs(value) do result[key] = plain(item) end
  return result
end

-- Some configs set cmd to a function that calls vim.lsp.rpc.start(cmd, ...). Call it with a stub
-- that records cmd. With no root_dir, configs that prefer a project's node_modules/.bin copy
-- report their default command.
local function command_of(cmd)
  if type(cmd) == "table" then return cmd end
  if type(cmd) ~= "function" then return nil end
  local recorded
  local original = vim.lsp.rpc.start
  vim.lsp.rpc.start = function(command)
    recorded = command
    error("recorded")
  end
  pcall(cmd, {}, {})
  vim.lsp.rpc.start = original
  return type(recorded) == "table" and recorded or nil
end

--- Servers enabled through vim.lsp.enable (Neovim 0.11+).
local function enabled_names()
  local names = {}
  local candidates = vim.tbl_keys(vim.lsp._enabled_configs or {})
  for _, file in ipairs(vim.api.nvim_get_runtime_file("lsp/*.lua", true)) do
    table.insert(candidates, vim.fn.fnamemodify(file, ":t:r"))
  end
  local seen = {}
  for _, name in ipairs(candidates) do
    if not seen[name] and vim.lsp.is_enabled and vim.lsp.is_enabled(name) then table.insert(names, name) end
    seen[name] = true
  end
  table.sort(names)
  return names
end

local function collect_servers()
  local servers = {}
  for _, name in ipairs(enabled_names()) do
    local resolved = vim.lsp.config[name]
    local cmd = resolved and command_of(resolved.cmd)
    if cmd then
      servers[name] = {
        cmd = cmd,
        filetypes = resolved.filetypes or {},
        root_markers = plain(resolved.root_markers) or {},
        settings = plain(resolved.settings) or vim.empty_dict(),
        init_options = plain(resolved.init_options) or vim.empty_dict(),
      }
    end
  end
  -- nvim-lspconfig's older framework, only when the configuration already loaded it.
  local configs = package.loaded["lspconfig.configs"]
  if type(configs) == "table" then
    for name, server in pairs(configs) do
      if not servers[name] and type(server) == "table" and server.manager and type(server.make_config) == "function" then
        local ok, config = pcall(server.make_config, vim.uv.cwd())
        local cmd = ok and command_of(config.cmd)
        if cmd then
          servers[name] = {
            cmd = cmd,
            filetypes = config.filetypes or {},
            root_markers = {}, -- This framework finds roots with a function, which cannot leave Neovim.
            settings = plain(config.settings) or vim.empty_dict(),
            init_options = plain(config.init_options) or vim.empty_dict(),
          }
        end
      end
    end
  end
  return servers
end

-- Neovim's extension and file name tables are locals of vim.filetype. Find them among the
-- upvalues of vim.filetype.match by what they hold; names are stripped from the runtime.
local function filetype_tables()
  local found = {}
  for index = 1, 200 do
    local name, value = debug.getupvalue(vim.filetype.match, index)
    if name == nil then break end
    if type(value) == "table" then
      if value.lua == "lua" and value.py == "python" then found.extension = value end
      if value[".bashrc"] ~= nil and value.py == nil then found.filename = value end
    end
  end
  return found
end

local FALLBACK_EXTENSIONS = {
  "astro", "bash", "c", "cc", "cjs", "cpp", "cs", "css", "cts", "cxx", "fish", "go", "h", "hpp", "htm",
  "html", "java", "js", "json", "jsonc", "jsx", "less", "lua", "m", "markdown", "md", "mdx", "mjs", "mm",
  "mts", "nu", "php", "prisma", "py", "pyi", "rb", "rs", "sass", "scss", "sh", "sql", "svelte", "swift",
  "toml", "ts", "tsx", "vue", "yaml", "yml", "zig", "zsh",
}

--- Extension -> filetype and file name -> filetype, for the filetypes some server handles.
local function file_mappings(servers)
  local in_use = {}
  for _, server in pairs(servers) do
    for _, filetype in ipairs(server.filetypes) do in_use[filetype] = true end
  end
  local tables = filetype_tables()
  local extensions, filenames = {}, {}
  local extension_keys = tables.extension and vim.tbl_keys(tables.extension) or FALLBACK_EXTENSIONS
  for _, extension in ipairs(extension_keys) do
    -- pi looks extensions up in lower case; an upper-case key such as C (C++) would overwrite c.
    if extension == extension:lower() then
      local ok, filetype = pcall(vim.filetype.match, { filename = "file." .. extension })
      if ok and filetype and in_use[filetype] then extensions[extension] = filetype end
    end
  end
  for _, name in ipairs(tables.filename and vim.tbl_keys(tables.filename) or {}) do
    if not name:find("/") then
      local ok, filetype = pcall(vim.filetype.match, { filename = name })
      if ok and filetype and in_use[filetype] then filenames[name] = filetype end
    end
  end
  return extensions, filenames
end

local function finish(result)
  local file = assert(io.open(out_path, "w"))
  file:write(vim.json.encode(result))
  file:close()
  vim.cmd("qa!")
end

local function export()
  -- Plugins that load when a file opens (lazy.nvim's BufReadPre and BufNewFile events). No FileType
  -- event: that would start servers.
  pcall(vim.api.nvim_exec_autocmds, "BufReadPre", { pattern = "pi-nvim-lsp-export" })
  pcall(vim.api.nvim_exec_autocmds, "BufNewFile", { pattern = "pi-nvim-lsp-export" })
  -- Wait until the set of enabled servers stops changing for 300 ms, at most 5 s.
  local last, since = nil, vim.uv.hrtime()
  vim.wait(5000, function()
    local now = table.concat(vim.tbl_keys(vim.lsp._enabled_configs or {}), ",") .. #vim.tbl_keys(package.loaded["lspconfig.configs"] or {})
    if now ~= last then last, since = now, vim.uv.hrtime() end
    return vim.uv.hrtime() - since >= 300e6
  end, 50)
  local servers = collect_servers()
  local extensions, filenames = file_mappings(servers)
  finish({
    servers = next(servers) and servers or vim.empty_dict(),
    extensions = next(extensions) and extensions or vim.empty_dict(),
    filenames = next(filenames) and filenames or vim.empty_dict(),
  })
end

-- After startup and lazy.nvim's VeryLazy, which it fires on VimEnter.
vim.api.nvim_create_autocmd("VimEnter", {
  once = true,
  callback = function()
    vim.schedule(function()
      local ok, err = pcall(export)
      if not ok then finish({ error = tostring(err) }) end
    end)
  end,
})
