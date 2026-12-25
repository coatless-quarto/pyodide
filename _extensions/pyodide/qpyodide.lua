-----
---- quarto-pyodide filter
----
---- Turns `{pyodide-python}` code blocks into insertion points, collects their
---- code and options into one JSON config, and adds the page files that run
---- Python in a Web Worker. Everything the page needs is inlined, so the
---- rendered HTML works from any static host.

local utils = require("qpyodide-utils")

-----
---- Document-level settings, set from the `pyodide` key in the YAML header

--- Define a variable to check if Pyodide is present.
---@type boolean
local missingPyodideCell = true

--- The Pyodide release loaded from jsDelivr when no `base-url` is given.
---@type string
local pyodideVersion = "314.0.8"

--- A custom location for Pyodide, set by the `base-url` option.
---@type string|nil
local customBaseUrl = nil

--- The build variant: `full` or `debug`.
---@type string
local buildVariant = "full"

--- The Python user's home directory and initial working directory.
---@type string
local homeDir = "/home/pyodide"

--- Whether the title block has a status line. Unset leaves it to the page,
--- which shows one if it has no Python panel.
---@type string|nil
local showStartUpMessage = nil

--- Where the Python panel goes: `margin`, `corner` or `none`.
---@type string
local panel = "margin"

--- Whether the header says if the page is cross-origin isolated.
---@type string
local showHeaderMessage = "false"

--- Whether a service worker makes the page cross-origin isolated: `auto` if
--- nothing on the page would suffer, `true` even then, or `false`.
---@type string
local crossOriginIsolation = "auto"

--- Whether cells show the logo of their language: `auto` on pages that have both
--- R and Python cells, `true` on every page, or `false`.
---@type string
local showLanguageLogo = "auto"

--- When the page loads Python: `auto` waits for the reader as long as every cell
--- is hidden, `true` waits on any page, and `false` loads Python along with the page.
---@type string
local loadOnDemand = "auto"

-- Whether a cell on the page has sliders
local hasSliders = false

-- Whether readers can let a cell fill the window
local hasExpandedView = true

--- Packages to install with micropip once Python starts.
---@type string[]
local packages = {}

-----
---- Cells

--- One Pyodide cell, as the page's scripts receive it
---@class QpyodideCellData
---@field id integer Position of the cell in the document, starting at 1
---@field code string Cell code without the `#|` option lines
---@field options QpyodideCellOptions
---@field sliders { name: string, min: number, max: number, step: number? }[]? Numbers in the code that readers can drag
---@field solution string? What to check the reader's answer against, for exercises
---@field checks string? The author's own code for that, which goes first
---@field message string? What to say about a correct answer
---@field mistakes { code: string, message: string }[]? Common wrong answers, and what to say about them
---@field setup { label: string, code: string }[]? What to run out of sight before the reader's code

--- Define a counter variable
---@type integer
local qpyodideCounter = 0

--- Initialize a table to store the cells
---@type QpyodideCellData[]
local qpyodideCapturedCodeBlocks = {}

--- Defaults for every cell. Mutable: `pyodide.cell-options` overwrites entries.
local qpyodideDefaultCellOptions = utils.buildDefaultCellOptions(quarto.doc.is_format("revealjs"))

-----
---- Options

--- Read every entry of a `pyodide:` list option as a string
---@param value table
---@return string[]
local function stringifyEach(value)
  local strings = {}
  for _, entry in pairs(value) do
    strings[#strings + 1] = pandoc.utils.stringify(entry)
  end
  return strings
end

--- Read an option that is `auto`, `true` or `false`. Anything else gets a
--- warning and counts as `auto`.
---@param key string
---@param value pandoc.MetaValue
---@return string
local function autoOrSwitch(key, value)
  local choice = pandoc.utils.stringify(value)
  if choice == "auto" or choice == "true" or choice == "false" then
    return choice
  end
  quarto.log.warning("The Pyodide option `" .. key .. ": " .. choice .. "` is not one of `auto`, `true` or `false`. Using `auto`.")
  return "auto"
end

--- Each option of the `pyodide` key in the YAML frontmatter, e.g.
---
--- ```yaml
--- pyodide:
---   version: 0.29.5
---   packages: [pandas, scikit-learn]
--- ```
---
--- with the function that applies it, in this order, so `show-header-message`
--- can switch on the startup message after `show-startup-message` is read.
---@type { key: string, apply: fun(value: pandoc.MetaValue, pyodide: table) }[]
local pyodideOptions = {
  -- Defaults for every cell in the document.
  { key = "cell-options",
    ---@param value table
    apply = function(value)
      for index, option in pairs(value) do
        qpyodideDefaultCellOptions[index] = pandoc.utils.stringify(option)
      end
    end },

  -- The Pyodide release, e.g. https://cdn.jsdelivr.net/pyodide/v<version>/full/
  { key = "version", apply = function(value)
    pyodideVersion = pandoc.utils.stringify(value)
  end },

  -- Where to load Pyodide from instead of jsDelivr. Replaces the versioned URL.
  { key = "base-url", apply = function(value, pyodide)
    customBaseUrl = pandoc.utils.stringify(value)
    if utils.isVariablePopulated(pyodide["version"]) then
      quarto.log.warning("Please do not specify both `base-url` and `version`. Using the `base-url` value to obtain Pyodide.")
    end
  end },

  -- `full` or `debug`.
  { key = "build-variant", apply = function(value)
    buildVariant = pandoc.utils.stringify(value)
  end },

  -- The home directory and initial working directory. Default: /home/pyodide
  { key = "home-dir", apply = function(value)
    homeDir = pandoc.utils.stringify(value)
  end },

  -- Where to show what Python is doing across the page, with its controls.
  { key = "panel", apply = function(value)
    local choice = pandoc.utils.stringify(value)
    if choice == "true" then choice = "margin" end
    if choice == "false" then choice = "none" end
    if choice == "margin" or choice == "corner" or choice == "none" then
      panel = choice
    else
      quarto.log.warning("The Pyodide option `panel: " .. choice .. "` is not one of `margin`, `corner` or `none`. Using `margin`.")
    end
  end },

  -- Show what Python is doing in the title block.
  { key = "show-startup-message", apply = function(value)
    showStartUpMessage = pandoc.utils.stringify(value)
  end },

  -- Display a header message, which needs the startup message.
  { key = "show-header-message", apply = function(value)
    showHeaderMessage = pandoc.utils.stringify(value)
    if showHeaderMessage == "true" then
      showStartUpMessage = "true"
    end
  end },

  -- Let Stop interrupt Python on hosts that can't send the headers it needs.
  { key = "cross-origin-isolation", apply = function(value)
    crossOriginIsolation = autoOrSwitch("cross-origin-isolation", value)
  end },

  -- Mark Python cells with a logo.
  { key = "show-language-logo", apply = function(value)
    showLanguageLogo = autoOrSwitch("show-language-logo", value)
  end },

  -- Load Python once a reader uses it.
  { key = "load-on-demand", apply = function(value)
    loadOnDemand = autoOrSwitch("load-on-demand", value)
  end },

  -- Let readers fill the window with a cell.
  { key = "expanded-view", apply = function(value)
    hasExpandedView = pandoc.utils.stringify(value) ~= "false"
  end },

  -- Install these packages with micropip at startup.
  { key = "packages",
    ---@param value table
    apply = function(value)
      packages = stringifyEach(value)
    end },
}

--- Parse the different Pyodide options set in the YAML frontmatter.
---@param meta pandoc.Meta
---@return pandoc.Meta
local function setPyodideInitializationOptions(meta)
  local pyodide = meta.pyodide
  if type(pyodide) == "table" then
    for _, option in ipairs(pyodideOptions) do
      if utils.isVariablePopulated(pyodide[option.key]) then
        option.apply(pyodide[option.key], pyodide)
      end
    end
  end

  -- With a base-url, the release is the one its path names, if any.
  local usedVersion = pyodideVersion
  if customBaseUrl then
    usedVersion = utils.versionInUrl(customBaseUrl)
  end
  if usedVersion and not utils.isSupportedVersion(usedVersion) then
    quarto.log.warning(
      "Pyodide " .. usedVersion .. " is older than 0.27, the oldest release quarto-pyodide supports. " ..
      "Cells may not run; please use 0.27 or later.")
  end

  return meta
end

-----
---- Page files

--- Obtain the contents in a template file
---@param template string
---@return string
local function readTemplateFile(template)
  -- The file sits next to this filter.
  -- https://quarto.org/docs/extensions/lua-api.html#includes
  local path = quarto.utils.resolve_path(template)

  -- Stop the render if the file is missing: every caller needs its contents.
  local file = assert(io.open(path, "r"),
          "\nWe were unable to read the template file `" .. template .. "` from the extension directory.\n\n" ..
          "Double check that the extension is fully available by comparing the \n" ..
          "`_extensions/coatless-quarto/pyodide` directory with the main repository:\n" ..
          "https://github.com/coatless-quarto/pyodide/tree/main/_extensions/pyodide\n\n" ..
          "You may need to modify `.gitignore` to allow the extension files using:\n" ..
          "!_extensions/*/*/*\n")

  local content = file:read("*a")
  file:close()
  return content
end

--- The service worker's file. Quarto copies it to the root of the website, or
--- next to a document on its own, so that it may handle every page there.
local ISOLATION_WORKER = "qpyodide-isolation-worker.js"

--- Whether the page gets the service worker. A page that carries its resources
--- is meant to be a single file.
---@return boolean
local function usesIsolationWorker()
  return crossOriginIsolation ~= "false" and not utils.isSingleFile(os.getenv("QUARTO_EXECUTE_INFO"))
end

--- The page's settings: one JSON object, safe inside an inline script.
---@return string
local function documentSettings()
  local indexURL = utils.buildIndexUrl(customBaseUrl, pyodideVersion, buildVariant)
  local config = utils.escapeForInlineScript(quarto.json.encode({
    indexURL = indexURL,
    homeDir = homeDir,
    packages = packages,
    showStartupMessage = showStartUpMessage and showStartUpMessage == "true",
    panel = panel,
    showHeaderMessage = showHeaderMessage == "true",
    showLanguageLogo = showLanguageLogo,
    loadOnDemand = loadOnDemand,
    isolationWorker = usesIsolationWorker() and ((quarto.project.offset or ".") .. "/" .. ISOLATION_WORKER) or nil,
    cells = qpyodideCapturedCodeBlocks,
  }))
  -- A function replacement keeps `%` in the JSON from being read as a pattern.
  return (readTemplateFile("qpyodide-document-settings.js"):gsub("{{CONFIG}}", function() return config end))
end

--- Wrap text in an element of the given kind. A `json` element carries the
--- text as one JSON string on one line: templates that indent every included
--- line (revealjs does) would otherwise break Python's indentation.
---@param text string
---@param kind 'css'|'module'|'json'
---@param id string|nil
---@return string
local function wrap(text, kind, id)
  local idAttribute = id and (' id="' .. id .. '"') or ""
  if kind == "css" then
    return "<style type=\"text/css\"" .. idAttribute .. ">\n" .. text .. "\n</style>"
  elseif kind == "json" then
    return "<script type=\"application/json\"" .. idAttribute .. ">" ..
      utils.escapeForInlineScript(quarto.json.encode(text)) .. "</script>"
  end
  return "<script type=\"module\"" .. idAttribute .. ">\n" .. text .. "\n</script>"
end

--- The scheme and host of an absolute URL, or nil for a relative one.
---@param url string
---@return string|nil
local function originOf(url)
  return url:match("^(https?://[^/]+)")
end

--- Page scripts, in the order they must run.
local PAGE_SCRIPTS = {
  "qpyodide-isolation.js",
  "qpyodide-engine.js",
  "qpyodide-output.js",
  "qpyodide-plots.js",
  "qpyodide-editor.js",
  "qpyodide-theme.js",
  "qpyodide-status.js",
  "qpyodide-dialog.js",
  "qpyodide-help-pages.js",
  "qpyodide-history.js",
  "qpyodide-variables.js",
  "qpyodide-panel.js",
  "qpyodide-cells.js",
}

-- The labels of the page's exercises. Hints and solutions can come before their
-- exercise, so a first pass over the page finds them.
---@type table<string, boolean>
local exercises = {}

--- Put the service worker next to the pages. Quarto 2 doesn't do that for a
--- dependency yet, so there we copy the file ourselves.
--- https://github.com/quarto-dev/q2/issues/1505
local function provideIsolationWorker()
  if quarto.version[1] < 2 then
    quarto.doc.add_html_dependency({
      name = "qpyodide-isolation-worker",
      serviceworkers = { ISOLATION_WORKER },
    })
    return
  end
  local folder = quarto.project.output_directory
  pandoc.system.make_directory(folder, true)
  local copy = assert(io.open(pandoc.path.join({ folder, ISOLATION_WORKER }), "w"))
  copy:write(readTemplateFile(ISOLATION_WORKER))
  copy:close()
end

--- Whether the page has a cell that readers can edit
---@return boolean
local function hasInteractiveCells()
  for _, cell in ipairs(qpyodideCapturedCodeBlocks) do
    if cell.options["context"] == "interactive" then return true end
  end
  return false
end

--- Add everything the page needs, once, after every cell has been seen.
local function ensurePyodideSetup()
  local indexURL = utils.buildIndexUrl(customBaseUrl, pyodideVersion, buildVariant)

  -- Start the connection to the Pyodide CDN while the page is still loading.
  local origin = originOf(indexURL)
  if origin then
    quarto.doc.include_text("in-header", '<link rel="preconnect" href="' .. origin .. '" crossorigin>')
  end

  -- The service worker looks for this mark, so it comes before the scripts.
  if usesIsolationWorker() then
    quarto.doc.include_text("in-header", '<meta name="quarto-isolation" content="' .. crossOriginIsolation .. '">')
    provideIsolationWorker()
  end

  -- Nothing here loads from another server: that would leave the page blank
  -- until it answers. Page scripts fetch Monaco later.
  quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-styling.css"), "css", "qpyodide-styles"))
  quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-icons.css"), "css"))
  quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-help-pages.css"), "css"))
  quarto.doc.include_text("in-header", wrap(documentSettings(), "module"))

  -- The worker and the Python runtime travel as data; the page starts the
  -- worker from a blob URL and hands it the runtime.
  quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-worker.js"), "json", "qpyodide-worker-source"))
  quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide_runtime.py"), "json", "qpyodide-python-runtime"))
  quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide_help.py"), "json", "qpyodide-python-help"))

  for _, file in ipairs(PAGE_SCRIPTS) do
    quarto.doc.include_text("in-header", wrap(readTemplateFile(file), "module"))
  end

  if hasSliders then
    quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-sliders.css"), "css"))
    quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-sliders.js"), "module"))
  end

  if hasExpandedView and hasInteractiveCells() then
    quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-expanded-view.css"), "css"))
    quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-expanded-view.js"), "module"))
  end

  if quarto.doc.is_format("revealjs") then
    quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-slide-layout.css"), "css"))
    quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-slide-layout.js"), "module"))
  end

  if next(exercises) then
    quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-exercises.css"), "css"))
    quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-exercises.js"), "module"))
    quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide_exercises.py"), "json", "qpyodide-python-exercises"))
  end

  -- Quarto leaves almost no right margin on a page with nothing to put there,
  -- and it can't know about the Python panel. Ask for the usual margin before
  -- the page is first drawn, so the text doesn't move.
  if panel == "margin" then
    quarto.doc.include_text("before-body", '<script>document.body.classList.remove("fullcontent")</script>')
  end

  quarto.doc.include_text("after-body", wrap(readTemplateFile("qpyodide-startup.js"), "module"))
end

-- The note for readers without JavaScript is on the page.
local saidHowToRun = false

--- Where the page puts the cell. Until then, and wherever scripts don't run,
--- such as feed readers and searches, it holds the plain code.
---@param counter integer
---@param code string
---@param options table<string, string>
---@return string
local function qpyodideJSCellInsertionCode(counter, code, options)
  local plain, note = "", ""
  -- The other kinds of cells don't show their code.
  if options["context"] == "interactive" then
    local size = tonumber(options["editor-font-scale"]) or 1
    plain = string.format('<pre class="qpyodide-static" style="font-size: %gem"><code>%s</code></pre>', size, utils.escapeForHtml(code))
    if not saidHowToRun then
      note = "\n<noscript>To run the code on this page, open it in a browser with JavaScript.</noscript>"
      saidHowToRun = true
    end
  end
  return '<div id="qpyodide-insertion-location-' .. counter .. '">' .. plain .. "</div>" .. note
end

--- Whether the block is a cell that the output format can host.
---@param el pandoc.CodeBlock
---@return boolean
local function isPyodideCell(el)
  -- Only formats that run JavaScript can host cells; EPUB keeps the code block.
  -- The engine-style class lets the cell run in VS Code or RStudio editor views, c.f.
  -- https://github.com/quarto-dev/quarto-cli/discussions/4761#discussioncomment-5338631
  return utils.isPyodideFormat(quarto.doc.is_format) and el.classes:includes("{pyodide-python}")
end

--- The code of each exercise's solution, by the label of the exercise.
---@type table<string, string>
local solutions = {}

--- The author's own check of each exercise, by the label of the exercise.
---@type table<string, string>
local checks = {}

--- The code that prepares each exercise, by the label of the exercise.
---@type table<string, string>
local setups = {}

--- Common wrong answers to each exercise, by the label of the exercise.
---@type table<string, { number: integer, code: string, message: string }[]>
local mistakes = {}

--- What to say to readers whose answer is correct, by the label of the exercise.
---@type table<string, string>
local praises = {}

--- The exercises whose solution readers can't open, by their labels.
---@type table<string, boolean>
local concealed = {}

--- The `message` of a cell, which is Markdown, as HTML.
---@param options QpyodideCellOptions
---@return string?
local function messageOf(options)
  local message = options["message"]
  -- In other cells, this option shows or hides what the code says.
  if not message or message == "true" or message == "false" then return nil end
  local blocks = pandoc.read(message, "markdown").blocks
  if #blocks == 0 then return nil end
  return (pandoc.write(pandoc.Pandoc({ pandoc.Plain(pandoc.utils.blocks_to_inlines(blocks)) }), "html"))
end

--- Note a common mistake.
---@param help { exercise: string, number: string }
---@param code string
---@param options QpyodideCellOptions
local function collectMistake(help, code, options)
  local message = messageOf(options)
  if not message then
    quarto.log.warning("The cell `" .. options["label"] .. "` needs a `message` for readers who make this mistake.")
    return
  end
  local known = mistakes[help.exercise] or {}
  mistakes[help.exercise] = known
  known[#known + 1] = {
    number = tonumber(help.number) or 0,
    code = code,
    message = message,
  }
end

--- The mistakes for one exercise, in the order of their numbers.
---@param label string
---@return { code: string, message: string }[]?
local function mistakesFor(label)
  local known = mistakes[label]
  if not known then return nil end
  table.sort(known, function(a, b) return a.number < b.number end)
  local sorted = {}
  for i, mistake in ipairs(known) do sorted[i] = { code = mistake.code, message = mistake.message } end
  return sorted
end

--- Find the exercises on the page, before anything on it changes.
---@param doc pandoc.Pandoc
local function findExercises(doc)
  local cells, ids = {}, {}
  doc:walk({
    CodeBlock = function(el)
      if not isPyodideCell(el) then return end
      local _, options = utils.extractCodeBlockOptions(el, qpyodideDefaultCellOptions)
      cells[#cells + 1] = options
      if options["reveal-solution"] == "false" then concealed[options["label"]] = true end
    end,
    Div = function(el) ids[#ids + 1] = el.identifier end,
  })
  exercises = utils.findExercises(cells, ids)
end

--- Close up a hint or a solution until the page moves it into its exercise.
---@param help { exercise: string, kind: string, number: string }
---@param content pandoc.Block
---@return pandoc.Block[]
local function helpBlocks(help, content)
  local open = string.format(
    '<details class="qpyodide-help-source" data-exercise="%s" data-kind="%s" data-number="%s"><summary>%s</summary>',
    utils.escapeForAttribute(help.exercise), help.kind, help.number, help.kind == "hint" and "Hint" or "Solution")
  return { pandoc.RawBlock("html", open), content, pandoc.RawBlock("html", "</details>") }
end

--- A hint or a solution in prose: `::: {#ex01-hint}`.
---@param el pandoc.Div
---@return pandoc.Block[]?
local function enableHelpDiv(el)
  local help = utils.helpFor(el.identifier, exercises)
  if not help or (help.kind ~= "hint" and help.kind ~= "solution") then return nil end
  if help.kind == "solution" then
    -- The Python in it, which can come in pieces with text in between.
    local pieces = {}
    el:walk({ CodeBlock = function(block)
      if block.classes:includes("python") then pieces[#pieces + 1] = block.text end
    end })
    if #pieces > 0 then solutions[help.exercise] = table.concat(pieces, "\n\n") end
    if concealed[help.exercise] then return {} end
  end
  return helpBlocks(help, el)
end

--- The sliders of a cell. Tells the author about those that can't work.
---@param sliders { name: string, range: string }[]
---@param code string
---@param options QpyodideCellOptions
---@return { name: string, min: number, max: number, step: number? }[]?
local function slidersFor(sliders, code, options)
  if options["context"] ~= "interactive" then return nil end
  local found = {}
  for _, slider in ipairs(sliders) do
    local name, cell = slider.name, " of the cell `" .. options["label"] .. "`"
    local parsed = utils.parseSlider(name, slider.range)
    if not parsed then
      quarto.log.warning("The slider `" .. name .. "`" .. cell .. " needs its lowest and highest number, such as `" .. name .. ": [5, 50]`.")
    else
      if not utils.setsNumber(code, name) then
        quarto.log.warning("The slider `" .. name .. "`" .. cell .. " needs `" .. name .. " = ` and a number in the code.")
      end
      found[#found + 1] = parsed
    end
  end
  hasSliders = hasSliders or #found > 0
  return #found > 0 and found or nil
end

--- Replace a `{pyodide-python}` code cell with an insertion point.
---@param el pandoc.CodeBlock
---@return pandoc.Block | pandoc.Block[]
local function enablePyodideCodeCell(el)
  if not isPyodideCell(el) then
    return el
  end

  local cellCode, cellOptions, sliders = utils.extractCodeBlockOptions(el, qpyodideDefaultCellOptions)
  local help = utils.helpFor(cellOptions["label"], exercises)
  if help then
    local text = table.concat(cellCode, "\n")
    if help.kind == "check" then
      checks[help.exercise] = text
      praises[help.exercise] = messageOf(cellOptions) or praises[help.exercise]
      return {}
    end
    if help.kind == "setup" then
      setups[help.exercise] = text
      return {}
    end
    if help.kind == "mistake" then
      collectMistake(help, text, cellOptions)
      return {}
    end
    if help.kind == "solution" then
      solutions[help.exercise] = text
      praises[help.exercise] = praises[help.exercise] or messageOf(cellOptions)
      if concealed[help.exercise] then return {} end
    end
    return helpBlocks(help, pandoc.CodeBlock(text, { class = "python" }))
  end

  missingPyodideCell = false
  qpyodideCounter = qpyodideCounter + 1

  cellOptions["exercise"] = tostring(utils.isExercise(cellOptions, exercises))
  cellOptions = utils.resolveCellDefaults(cellOptions, qpyodideCounter)
  if cellOptions["inherit"] == "false" and cellOptions["envir"] == "global" then
    quarto.log.warning("The cell `" .. cellOptions["label"] .. "` can't have both `inherit: false` and `envir: global`. Leave out one of them.")
  end

  local code = table.concat(cellCode, "\n")
  table.insert(qpyodideCapturedCodeBlocks, {
    id = qpyodideCounter,
    code = code,
    options = cellOptions,
    sliders = slidersFor(sliders, code, cellOptions),
  })

  -- Plain is what pandoc would wrap a bare RawInline in; a RawBlock changes
  -- dashboard layout.
  return pandoc.Plain({ pandoc.RawInline("html", qpyodideJSCellInsertionCode(qpyodideCounter, code, cellOptions)) })
end

--- Add Pyodide to the page if it has at least one cell.
---@param doc pandoc.Pandoc
---@return pandoc.Pandoc
local function stitchDocument(doc)
  if missingPyodideCell then
    return doc
  end
  local starts, problems = {}, {}
  for _, cell in ipairs(qpyodideCapturedCodeBlocks) do
    local label, exercise = cell.options["label"], cell.options["exercise"] == "true"
    starts[label] = starts[label] or {
      code = cell.code,
      exercise = exercise,
      setup = exercise and setups[label] or nil,
      solution = solutions[label],
      buildsOn = exercise and cell.options["builds-on"] or nil,
    }
  end
  for _, cell in ipairs(qpyodideCapturedCodeBlocks) do
    local options = cell.options
    if options["exercise"] == "true" then
      local pieces, problem = utils.startOf(options["label"], starts)
      if #pieces > 0 then cell.setup = pieces end
      -- Every exercise further down the chain has the same one.
      if problem and not problems[problem] then
        quarto.log.warning(problem)
        problems[problem] = true
      end
    end
    if options["exercise"] == "true" and options["check"] ~= "false" then
      cell.checks = checks[options["label"]]
      cell.message = praises[options["label"]]
      if not cell.checks then cell.solution = solutions[options["label"]] end
      -- An answer is only a mistake once the solution says that it is wrong.
      if cell.solution then cell.mistakes = mistakesFor(options["label"]) end
    end
  end
  ensurePyodideSetup()
  return doc
end

return {
  {
    Meta = setPyodideInitializationOptions
  },
  {
    Pandoc = findExercises
  },
  {
    CodeBlock = enablePyodideCodeCell,
    Div = enableHelpDiv
  },
  {
    Pandoc = stitchDocument
  }
}
