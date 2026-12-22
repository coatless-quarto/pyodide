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

--- Whether the status header is shown.
---@type string
local showStartUpMessage = "true"

--- Whether the header says if the page is cross-origin isolated.
---@type string
local showHeaderMessage = "false"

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

  -- Display a startup message indicating the Pyodide state at the top of the document.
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

--- The page's settings: one JSON object, safe inside an inline script.
---@return string
local function documentSettings()
  local indexURL = utils.buildIndexUrl(customBaseUrl, pyodideVersion, buildVariant)
  local config = utils.escapeForInlineScript(quarto.json.encode({
    indexURL = indexURL,
    homeDir = homeDir,
    packages = packages,
    showStartupMessage = showStartUpMessage == "true",
    showHeaderMessage = showHeaderMessage == "true",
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
    return "<style type=\"text/css\">\n" .. text .. "\n</style>"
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
  "qpyodide-engine.js",
  "qpyodide-output.js",
  "qpyodide-editor.js",
  "qpyodide-theme.js",
  "qpyodide-status.js",
  "qpyodide-history.js",
  "qpyodide-cells.js",
}

--- Add everything the page needs, once, after every cell has been seen.
local function ensurePyodideSetup()
  local indexURL = utils.buildIndexUrl(customBaseUrl, pyodideVersion, buildVariant)

  -- Start the connection to the Pyodide CDN while the page is still loading.
  local origin = originOf(indexURL)
  if origin then
    quarto.doc.include_text("in-header", '<link rel="preconnect" href="' .. origin .. '" crossorigin>')
  end

  quarto.doc.include_text("in-header", [[
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/monaco-editor@0.58.0/min/vs/editor/editor.main.css" />
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.2/css/all.min.css" integrity="sha512-SnH5WK+bZxgPHs44uWIX+LLJAJ9/2PkPKZ5QiAj6Ta86w+fsb2TkcmfRyVX3pBnMFcV7oQPJkl9QevSCWr3W6A==" crossorigin="anonymous" referrerpolicy="no-referrer" />]])

  quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-styling.css"), "css"))
  quarto.doc.include_text("in-header", wrap(documentSettings(), "module"))

  -- The worker and the Python runtime travel as data; the page starts the
  -- worker from a blob URL and hands it the runtime.
  quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide-worker.js"), "json", "qpyodide-worker-source"))
  quarto.doc.include_text("in-header", wrap(readTemplateFile("qpyodide_runtime.py"), "json", "qpyodide-python-runtime"))

  for _, file in ipairs(PAGE_SCRIPTS) do
    quarto.doc.include_text("in-header", wrap(readTemplateFile(file), "module"))
  end

  -- Quarto leaves almost no right margin on a page with nothing to put there,
  -- and it can't know about the Python links. Ask for the usual margin before
  -- the page is first drawn, so the text doesn't move.
  quarto.doc.include_text("before-body", '<script>document.body.classList.remove("fullcontent")</script>')

  quarto.doc.include_file("before-body", "qpyodide-monaco-editor-init.html")

  quarto.doc.include_text("after-body", wrap(readTemplateFile("qpyodide-startup.js"), "module"))
end

--- Where the page puts the cell, and what readers without JavaScript see.
---@param counter integer
---@return string
local function qpyodideJSCellInsertionCode(counter)
  local insertionLocation = '<div id="qpyodide-insertion-location-' .. counter .. '"></div>\n'
  local noscriptWarning = '<noscript>Please enable JavaScript to experience the dynamic code cell content on this page.</noscript>'
  return insertionLocation .. noscriptWarning
end

--- Replace a `{pyodide-python}` code cell with an insertion point.
---@param el pandoc.CodeBlock
---@return pandoc.Block
local function enablePyodideCodeCell(el)
  -- Only formats that run JavaScript can host cells; EPUB keeps the code block.
  if not (el.attr and utils.isPyodideFormat(quarto.doc.is_format)) then
    return el
  end

  -- The engine-style class lets the cell run in VS Code or RStudio editor views, c.f.
  -- https://github.com/quarto-dev/quarto-cli/discussions/4761#discussioncomment-5338631
  if not el.attr.classes:includes("{pyodide-python}") then
    return el
  end

  missingPyodideCell = false
  qpyodideCounter = qpyodideCounter + 1

  local cellCode, cellOptions = utils.extractCodeBlockOptions(el, qpyodideDefaultCellOptions)
  cellOptions = utils.resolveCellDefaults(cellOptions, qpyodideCounter)

  table.insert(qpyodideCapturedCodeBlocks, {
    id = qpyodideCounter,
    code = table.concat(cellCode, "\n"),
    options = cellOptions,
  })

  -- Plain is what pandoc would wrap a bare RawInline in; a RawBlock changes
  -- dashboard layout.
  return pandoc.Plain({ pandoc.RawInline("html", qpyodideJSCellInsertionCode(qpyodideCounter)) })
end

--- Add Pyodide to the page if it has at least one cell.
---@param doc pandoc.Pandoc
---@return pandoc.Pandoc
local function stitchDocument(doc)
  if missingPyodideCell then
    return doc
  end
  ensurePyodideSetup()
  return doc
end

return {
  {
    Meta = setPyodideInitializationOptions
  },
  {
    CodeBlock = enablePyodideCodeCell
  },
  {
    Pandoc = stitchDocument
  }
}
