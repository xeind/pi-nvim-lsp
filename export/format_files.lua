-- Formats files the way the user's Neovim does, with conform.nvim, and writes a JSON report to
-- the file named by $PI_NVIM_LSP_FORMAT_OUT:
--   { results = [ { path, changed, formatters, error? } ] }   or   { error = "..." }
-- The files to format are a JSON array of absolute paths in $PI_NVIM_LSP_FORMAT_FILES.
--
-- Run with: nvim --headless -i NONE --cmd "lua dofile(vim.env.PI_NVIM_LSP_FORMAT_SCRIPT)"

-- The guards come first: if anything below fails, the user's configuration must not run unguarded.
-- Formatters must run, so processes may start; installers may not. A plugin manager would
-- install or update plugins and rewrite its lockfile, and Mason would install packages.
local INSTALLERS = {
  curl = true, wget = true, npm = true, pnpm = true, yarn = true, bun = true, pip = true, pip3 = true,
  cargo = true, go = true, gem = true, luarocks = true, unzip = true, tar = true, gzip = true,
}
-- git may read (plugins such as gitsigns run rev-parse or diff); it may not download or change a checkout.
local GIT_WRITES = {
  clone = true, fetch = true, pull = true, checkout = true, switch = true, reset = true, merge = true,
  rebase = true, submodule = true, ["sparse-checkout"] = true, gc = true, commit = true, push = true,
}
local function git_subcommand(args)
  local index = 1
  while args and args[index] do
    local word = args[index]
    if word == "-c" or word == "-C" or word == "--git-dir" or word == "--work-tree" then
      index = index + 2
    elseif word:sub(1, 1) == "-" then
      index = index + 1
    else
      return word
    end
  end
end
local spawn = vim.uv.spawn
vim.uv.spawn = function(path, options, ...)
  local program = type(path) == "string" and vim.fs.basename(path) or ""
  if INSTALLERS[program] or (program == "git" and GIT_WRITES[git_subcommand(options and options.args) or ""]) then
    error("pi-nvim-lsp format: " .. program .. " may not install or update anything here")
  end
  return spawn(path, options, ...)
end

-- Opening a file would start its language servers; formatting does not need them.
vim.lsp.start = function() return nil end

-- Without its inputs, quit before the configuration loads.
local out_path = vim.env.PI_NVIM_LSP_FORMAT_OUT
local decoded, paths = pcall(vim.json.decode, vim.env.PI_NVIM_LSP_FORMAT_FILES or "")
if not out_path or not decoded or type(paths) ~= "table" then vim.cmd("cquit 2") end

-- A configuration can test this to skip work that formatting does not need.
vim.g.pi_nvim_lsp_format = true

local function finish(result)
  local file = assert(io.open(out_path, "w"))
  file:write(vim.json.encode(result))
  file:close()
  vim.cmd("qa!")
end

local function buffer_text(bufnr)
  return table.concat(vim.api.nvim_buf_get_lines(bufnr, 0, -1, false), "\n")
end

local function format_all()
  local ok, conform = pcall(require, "conform")
  if not ok then
    return finish({ error = "This Neovim configuration has no conform.nvim, so there is no formatter to run." })
  end
  local results = {}
  for _, path in ipairs(paths) do
    local result = { path = path, changed = false, formatters = {} }
    -- noautocmd: the file's read hooks (git signs, sessions, linters) are not needed to format it,
    -- and one that fails would stop the file from opening. The filetype, which picks the formatter,
    -- is set by hand.
    local opened, open_error = pcall(vim.cmd, "noautocmd edit " .. vim.fn.fnameescape(path))
    if not opened then
      result.error = tostring(open_error)
    else
      local bufnr = vim.api.nvim_get_current_buf()
      local filetype = vim.filetype.match({ buf = bufnr, filename = path })
      if filetype then pcall(function() vim.bo[bufnr].filetype = filetype end) end
      for _, formatter in ipairs(conform.list_formatters_to_run(bufnr)) do
        table.insert(result.formatters, formatter.name)
      end
      if #result.formatters == 0 then
        -- conform lists only formatters it can run; the configured ones say what to install.
        local configured = vim.iter(conform.list_formatters_for_buffer(bufnr)):flatten():totable()
        local filetype = vim.bo[bufnr].filetype ~= "" and vim.bo[bufnr].filetype or "(none)"
        result.error = #configured > 0
            and ("configured for " .. filetype .. " but not installed: " .. table.concat(configured, ", "))
          or ("no formatter is configured for filetype " .. filetype)
      else
        local before = buffer_text(bufnr)
        local formatted, format_error = pcall(conform.format, { bufnr = bufnr, async = false, timeout_ms = 20000, lsp_format = "never" })
        if not formatted then result.error = tostring(format_error) end
        if buffer_text(bufnr) ~= before then
          -- noautocmd: a format-on-save hook would format a second time.
          vim.api.nvim_buf_call(bufnr, function() vim.cmd("silent noautocmd write") end)
          result.changed = true
        end
      end
    end
    table.insert(results, result)
  end
  finish({ results = results })
end

-- After startup and lazy.nvim's VeryLazy, which it fires on VimEnter.
vim.api.nvim_create_autocmd("VimEnter", {
  once = true,
  callback = function()
    vim.schedule(function()
      local ok, err = pcall(format_all)
      if not ok then finish({ error = tostring(err) }) end
    end)
  end,
})
