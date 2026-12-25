--- Pure helpers for the quarto-pyodide filter.
---
--- This module deliberately references no `quarto` and no `pandoc` global so
--- that the test harness can load it directly. Anything format-dependent is
--- passed in as a parameter by qpyodide.lua.
local M = {}

--- Where Pyodide releases live on jsDelivr.
M.cdnBaseUrl = "https://cdn.jsdelivr.net/pyodide/"

--- The oldest Pyodide release the worker engine is tested against.
M.minimumVersion = { 0, 27, 0 }

--- Options for one Pyodide cell: the defaults, overridden by
--- `pyodide.cell-options` and then by the cell's `#|` lines. Values read from
--- a document are strings. Unknown keys pass through.
---@class QpyodideCellOptions: { [string]: string }

--- Check if variable missing or an empty string
---@param s any
---@return boolean
function M.isVariableEmpty(s)
  return s == nil or s == ''
end

--- Check if variable is present
---@param s any
---@return boolean
function M.isVariablePopulated(s)
  return not M.isVariableEmpty(s)
end

--- Copy the top level value and its direct children
---@generic T
---@param original T
---@return T
function M.shallowcopy(original)
  if type(original) ~= 'table' then
    return original
  end
  local copy = {}
  for key, value in pairs(original) do
    copy[key] = value
  end
  return copy
end

--- Append a `/` unless the string already ends with one.
---@param s string
---@return string
function M.ensureTrailingSlash(s)
  if s:sub(-1) == "/" then
    return s
  end
  return s .. "/"
end

--- Build the URL Pyodide is loaded from.
--- A `base-url` replaces the versioned jsDelivr URL; the build variant is
--- appended either way.
---@param baseUrl string|nil
---@param version string
---@param buildVariant string
---@return string
function M.buildIndexUrl(baseUrl, version, buildVariant)
  local base
  if M.isVariablePopulated(baseUrl) then
    base = M.ensureTrailingSlash(baseUrl)
  else
    base = M.cdnBaseUrl .. "v" .. version .. "/"
  end
  return base .. M.ensureTrailingSlash(buildVariant)
end

--- The Pyodide release a base-url names, if it names one: 0.26.4 in
--- .../pyodide/v0.26.4/, .../npm/pyodide@0.26.4/ or .../pyodide/0.26.4/.
---@param url string
---@return string|nil
function M.versionInUrl(url)
  local text = tostring(url)
  for _, pattern in ipairs({ "/v(%d+%.%d+%.%d+)[^/]*/", "@(%d+%.%d+%.%d+)[^/]*/", "/(%d+%.%d+%.%d+)[^/]*/" }) do
    local version = text:match(pattern)
    if version then
      return version
    end
  end
  return nil
end

--- Whether a version is at least the supported floor. A version that does
--- not parse as major.minor.patch is given the benefit of the doubt.
---@param version string
---@return boolean
function M.isSupportedVersion(version)
  local major, minor, patch = tostring(version):match("^(%d+)%.(%d+)%.(%d+)")
  if not major then
    return true
  end
  local parts = { tonumber(major), tonumber(minor), tonumber(patch) }
  for index, floor in ipairs(M.minimumVersion) do
    if parts[index] ~= floor then
      return parts[index] > floor
    end
  end
  return true
end

--- Make JSON safe to place inside an inline <script> element.
--- `<` only appears inside JSON strings, so `\u003c` keeps the data identical
--- while cell code such as `</script>` or `<!-- <script>` can no longer end
--- the element early or switch the HTML parser into a script-escape state.
---@param text string
---@return string
function M.escapeForInlineScript(text)
  return (text:gsub("<", "\\u003c"))
end

--- Whether the page is rendered with its resources inside it. Only the record
--- Quarto keeps of the render says so.
---@param infoPath string|nil The file `QUARTO_EXECUTE_INFO` names
---@return boolean
function M.isSingleFile(infoPath)
  local file = infoPath and io.open(infoPath, "r")
  if not file then return false end
  local read, info = pcall(pandoc.json.decode, file:read("a"), false)
  file:close()
  local settings = read and type(info) == "table" and info.format and info.format.pandoc or {}
  return settings["embed-resources"] == true or settings["self-contained"] == true
end

--- Make code safe to place between HTML tags.
---@param text string
---@return string
function M.escapeForHtml(text)
  return (text:gsub("[&<>]", { ["&"] = "&amp;", ["<"] = "&lt;", [">"] = "&gt;" }))
end

--- Escape text for an HTML attribute in double quotes.
---@param text string
---@return string
function M.escapeForAttribute(text)
  return (M.escapeForHtml(text):gsub('"', "&quot;"))
end

--- Remove lines with only whitespace until the first non-whitespace character.
---@param codeLines string[] Modified in place
---@return string[]
function M.removeEmptyLinesUntilContent(codeLines)
  while codeLines[1] and codeLines[1]:match("^%s*$") do
    table.remove(codeLines, 1)
  end
  return codeLines
end

--- Build a fresh table of cell-option defaults.
--- `isRevealJS` is passed in because qpyodide.lua owns the Quarto coupling.
---@param isRevealJS boolean
---@return QpyodideCellOptions
function M.buildDefaultCellOptions(isRevealJS)
  return {
    ["context"] = "interactive",
    ["autorun"] = "",
    ["read-only"] = "false",
    ["save-edits"] = "true",
    ["history"] = "true",
    ["label"] = "",
    ["envir"] = "",
    ["exercise"] = "",
    ["check"] = "true",
    ["reveal-solution"] = "true",
    ["builds-on"] = "",
    ["inherit"] = "true",
    ["classes"] = "",
    ["results"] = "markup",
    ["output"] = "true",
    ["warning"] = "true",
    ["message"] = "true",
    ["comment"] = "",
    ["row-numbers"] = "",
    ["column-types"] = "",
    ["fig-width"] = "",
    ["fig-height"] = "",
    ["dpi"] = "",
    ["fig-cap"] = "",
    ["out-width"] = "",
    ["out-height"] = "",
    ["editor-font-scale"] = isRevealJS and "0.5" or "1",
    ["editor-max-height"] = "",
    ["editor-quick-suggestions"] = "true",
    ["editor-word-wrap"] = "true",
    ["editor-code-line-numbers"] = "",
  }
end

--- Merge local cell options over a defaults table.
--- A matched pair of surrounding quotes is removed; quotes inside the value stay.
---@param defaults QpyodideCellOptions
---@param localOptions table<string, string>
---@return QpyodideCellOptions
function M.mergeCellOptions(defaults, localOptions)
  local mergedOptions = M.shallowcopy(defaults)
  for key, value in pairs(localOptions) do
    if type(value) == "string" then
      local double, single = value:match('^"(.*)"$'), value:match("^'(.*)'$")
      -- As in YAML, `\"` is a quote inside double quotes and `''` one inside single quotes.
      if double then
        value = double:gsub('\\(["\\])', "%1")
      elseif single then
        value = single:gsub("''", "'")
      end
    end
    mergedOptions[key] = value
  end
  return mergedOptions
end

--- Extract Quarto code cell options from the block's text.
---@param block { text: string } A pandoc.CodeBlock, or any table with its text
---@param defaults QpyodideCellOptions
---@return string[] code The code lines without `#|` option lines
---@return QpyodideCellOptions options
---@return { name: string, range: string }[] sliders What is indented below `sliders`
function M.extractCodeBlockOptions(block, defaults)
  local cellOptions, sliders = {}, {}
  local codeLines = {}
  -- How far `sliders` is indented, while what follows belongs to it
  local slidersAt = nil

  for line in block.text:gmatch("([^\r\n]*)[\r\n]?") do
    local indent, key, value = line:match("^#|(%s*)(.-):%s*(.-)%s*$")
    if key and slidersAt and #indent > slidersAt then
      sliders[#sliders + 1] = { name = key, range = value }
    elseif key then
      slidersAt = key == "sliders" and #indent or nil
      if not slidersAt then cellOptions[key] = value end
    else
      table.insert(codeLines, line)
    end
  end

  -- gmatch yields one empty match after the final line; drop trailing blanks
  -- so the code ends where the author's code ends.
  while #codeLines > 0 and codeLines[#codeLines]:match("^%s*$") do
    table.remove(codeLines)
  end

  return M.removeEmptyLinesUntilContent(codeLines), M.mergeCellOptions(defaults, cellOptions), sliders
end

--- Read what the author says about a slider: `[lowest, highest]`, or with a step.
---@param name string What the code calls the number
---@param range string
---@return { name: string, min: number, max: number, step: number? }? slider Nil if it makes no sense
function M.parseSlider(name, range)
  local inside = range:match("^%[([^%]]*)%]%s*$") or range:match("^%[([^%]]*)%]%s+#")
  if not inside or not name:match("^[%w_]+$") then return nil end
  local numbers = {}
  for part in (inside .. ","):gmatch("([^,]*),") do
    local number = tonumber(part)
    if not number then return nil end
    numbers[#numbers + 1] = number
  end
  local min, max, step = table.unpack(numbers)
  if #numbers < 2 or #numbers > 3 or min >= max or (step and step <= 0) then return nil end
  return { name = name, min = min, max = max, step = step }
end

--- Whether the code gives a number to a name, roughly. The page looks closer.
---@param code string
---@param name string
---@return boolean
function M.setsNumber(code, name)
  return code:find("%f[%w_.]" .. name .. "%s*=%s*%-?%.?%d") ~= nil
end

--- Fill in the defaults that depend on the cell: its label, whether it runs on
--- its own, and an environment of its own if it is an exercise or starts clean.
---@param options QpyodideCellOptions
---@param counter integer
---@return QpyodideCellOptions
function M.resolveCellDefaults(options, counter)
  local resolved = M.shallowcopy(options)
  if M.isVariableEmpty(resolved["label"]) then
    resolved["label"] = "unnamed-chunk-" .. counter
  end
  if M.isVariableEmpty(resolved["autorun"]) then
    resolved["autorun"] = resolved["context"] == "interactive" and "false" or "true"
  end
  local alone = resolved["exercise"] == "true" or resolved["inherit"] == "false"
  if alone and M.isVariableEmpty(resolved["envir"]) then
    resolved["envir"] = resolved["label"]
  end
  return resolved
end

--- What a label such as `ex01-hint`, `ex01-hint-2`, `ex01-solution`, `ex01-check`, `ex01-mistake` or
--- `ex01-setup` belongs to.
---@param label string
---@param exercises table<string, boolean> The labels of the page's exercises
---@return { exercise: string, kind: string, number: string }? help Nil unless it names an exercise
function M.helpFor(label, exercises)
  for _, pattern in ipairs({
    "^(.+)%-(hint)$", "^(.+)%-(hint)%-(%d+)$", "^(.+)%-(solution)$", "^(.+)%-(check)$",
    "^(.+)%-(mistake)$", "^(.+)%-(mistake)%-(%d+)$", "^(.+)%-(setup)$",
  }) do
    local exercise, kind, number = label:match(pattern)
    if exercise and exercises[exercise] then
      return { exercise = exercise, kind = kind, number = number or "" }
    end
  end
  return nil
end

--- Whether a cell may be an exercise: readers run it, and the author doesn't say no.
---@param options QpyodideCellOptions
---@return boolean
local function mayBeExercise(options)
  return options["context"] == "interactive" and options["exercise"] ~= "false"
end

--- The labels of the page's exercises: cells that say so or build on others, and cells that a
--- hint, a solution, a check or a mistake is named after. Names such as
--- `plot-setup` are too common to tell.
---@param cells QpyodideCellOptions[] The options of every cell
---@param ids string[] The ids of every div
---@return table<string, boolean>
function M.findExercises(cells, ids)
  local candidates, exercises = {}, {}
  for _, options in ipairs(cells) do
    if mayBeExercise(options) then
      candidates[options["label"]] = true
      if options["exercise"] == "true" or not M.isVariableEmpty(options["builds-on"]) then
        exercises[options["label"]] = true
      end
    end
  end
  local names = { table.unpack(ids) }
  for _, options in ipairs(cells) do names[#names + 1] = options["label"] end
  for _, name in ipairs(names) do
    local help = M.helpFor(name, candidates)
    if help and help.kind ~= "setup" then exercises[help.exercise] = true end
  end
  return exercises
end

--- Whether a cell is one of the page's exercises.
---@param options QpyodideCellOptions
---@param exercises table<string, boolean> What `findExercises` found
---@return boolean
function M.isExercise(options, exercises)
  if not mayBeExercise(options) then return false end
  return options["exercise"] == "true" or (options["label"] ~= "" and exercises[options["label"]] == true)
end

--- What `startOf` needs to know about a cell
---@class QpyodideStartingPoint
---@field code string
---@field exercise boolean?
---@field setup string? Code that prepares the exercise
---@field solution string?
---@field buildsOn string? The label of the cell it starts from

--- The code that an exercise starts from, in order: that of the cell it builds
--- on, which may build on others itself, then its own setup.
---@param label string
---@param cells table<string, QpyodideStartingPoint> Every cell, by its label
---@return { label: string, code: string }[] pieces
---@return string? problem What to tell the author
function M.startOf(label, cells)
  local pieces, seen, problem = {}, {}, nil
  local function add(name)
    local cell = cells[name]
    local base = cell.buildsOn
    seen[name] = true
    if M.isVariableEmpty(base) then
      base = nil
    elseif not cells[base] then
      problem = "The exercise `" .. name .. "` builds on `" .. base .. "`, but no cell has that label."
    elseif seen[base] then
      problem = "The exercise `" .. name .. "` builds on `" .. base .. "`, which builds on `" .. name .. "` itself."
    else
      add(base)
      if not cells[base].exercise then
        pieces[#pieces + 1] = { label = base, code = cells[base].code }
      elseif cells[base].solution then
        pieces[#pieces + 1] = { label = base .. "-solution", code = cells[base].solution }
      else
        problem = "The exercise `" .. name .. "` builds on `" .. base .. "`, which has no solution with code."
      end
    end
    if cell.setup then pieces[#pieces + 1] = { label = name .. "-setup", code = cell.setup } end
  end
  add(label)
  return pieces, problem
end

--- Check whether the output format can host Pyodide cells: HTML that runs
--- JavaScript, or Markdown. EPUB counts as "html" but runs no scripts, so it
--- keeps the plain code block.
---@param isFormat fun(name: string): boolean
---@return boolean
function M.isPyodideFormat(isFormat)
  return isFormat("html:js") or isFormat("markdown")
end

return M
