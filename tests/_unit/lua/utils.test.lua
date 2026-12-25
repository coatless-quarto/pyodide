local tap = require("tap")
local utils = require("qpyodide-utils")

-- isVariableEmpty / isVariablePopulated
tap.eq(utils.isVariableEmpty(nil), true, "isVariableEmpty: nil is empty")
tap.eq(utils.isVariableEmpty(""), true, "isVariableEmpty: empty string is empty")
tap.eq(utils.isVariableEmpty("x"), false, "isVariableEmpty: non-empty string is not empty")
tap.eq(utils.isVariablePopulated(nil), false, "isVariablePopulated: nil is not populated")
tap.eq(utils.isVariablePopulated("x"), true, "isVariablePopulated: string is populated")

-- shallowcopy
local original = { a = 1, nested = { b = 2 } }
local copy = utils.shallowcopy(original)
copy.a = 99
tap.eq(original.a, 1, "shallowcopy: top level is detached")
tap.ok(copy.nested == original.nested, "shallowcopy: nested table is shared by reference")
tap.eq(utils.shallowcopy("scalar"), "scalar", "shallowcopy: non-table returned as-is")

-- ensureTrailingSlash
tap.eq(utils.ensureTrailingSlash("full"), "full/", "slash: added when missing")
tap.eq(utils.ensureTrailingSlash("full/"), "full/", "slash: kept when present")

-- buildIndexUrl
tap.eq(utils.buildIndexUrl(nil, "314.0.8", "full"),
       "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/", "index url: default")
tap.eq(utils.buildIndexUrl(nil, "0.27.2", "debug/"),
       "https://cdn.jsdelivr.net/pyodide/v0.27.2/debug/", "index url: variant keeps one slash")
tap.eq(utils.buildIndexUrl("https://example.test/p", "314.0.8", "full"),
       "https://example.test/p/full/", "index url: base-url gains slashes")
tap.eq(utils.buildIndexUrl("pyodide/", "314.0.8", "debug"),
       "pyodide/debug/", "index url: relative base-url kept relative")

-- versionInUrl
tap.eq(utils.versionInUrl("https://cdn.jsdelivr.net/pyodide/v0.26.4/"), "0.26.4", "url version: jsDelivr pyodide path")
tap.eq(utils.versionInUrl("https://cdn.jsdelivr.net/npm/pyodide@0.25.1/"), "0.25.1", "url version: npm package path")
tap.eq(utils.versionInUrl("https://example.org/pyodide/314.0.8/"), "314.0.8", "url version: bare version folder")
tap.eq(utils.versionInUrl("pyodide/"), nil, "url version: none in a plain folder")

-- isSupportedVersion
tap.eq(utils.isSupportedVersion("0.26.4"), false, "version: 0.26 unsupported")
tap.eq(utils.isSupportedVersion("0.27.0"), true, "version: floor")
tap.eq(utils.isSupportedVersion("0.29.5"), true, "version: 0.29")
tap.eq(utils.isSupportedVersion("314.0.8"), true, "version: 314")
tap.eq(utils.isSupportedVersion("latest"), true, "version: unparseable is not warned about")

-- escapeForInlineScript
tap.eq(utils.escapeForInlineScript('{"c":"</script><!--"}'), '{"c":"\\u003c/script>\\u003c!--"}',
       "escape: no raw <")

-- isSingleFile
local function singleFile(text)
  local path = os.tmpname()
  local file = assert(io.open(path, "w"))
  file:write(text)
  file:close()
  local answer = utils.isSingleFile(path)
  os.remove(path)
  return answer
end
tap.eq(singleFile('{"format":{"pandoc":{"embed-resources":true}}}'), true, "isSingleFile: embed-resources")
tap.eq(singleFile('{"format":{"pandoc":{"self-contained":true}}}'), true, "isSingleFile: its older name")
tap.eq(singleFile('{"format":{"pandoc":{"embed-resources":false}}}'), false, "isSingleFile: resources beside the page")
tap.eq(singleFile("not JSON"), false, "isSingleFile: a record it can't read")
tap.eq(utils.isSingleFile(nil), false, "isSingleFile: no record")

-- escapeForHtml
tap.eq(utils.escapeForHtml('a < b & "c" </pre>'), 'a &lt; b &amp; "c" &lt;/pre&gt;', "escape: code reads the same in HTML")

-- removeEmptyLinesUntilContent
tap.eq(utils.removeEmptyLinesUntilContent({ "", "  ", "code", "", "more" }),
       { "code", "", "more" }, "removeEmptyLines: strips leading blanks, keeps interior")
tap.eq(utils.removeEmptyLinesUntilContent({ "", "  " }), {}, "removeEmptyLines: all-blank becomes empty")

-- buildDefaultCellOptions
local defaults = utils.buildDefaultCellOptions(false)
tap.eq(defaults, {
  ["context"] = "interactive", ["autorun"] = "", ["read-only"] = "false", ["save-edits"] = "true", ["history"] = "true", ["label"] = "", ["envir"] = "", ["exercise"] = "", ["check"] = "true", ["reveal-solution"] = "true", ["builds-on"] = "", ["inherit"] = "true",
  ["classes"] = "", ["results"] = "markup", ["output"] = "true", ["warning"] = "true",
  ["message"] = "true", ["comment"] = "", ["row-numbers"] = "", ["column-types"] = "", ["fig-width"] = "", ["fig-height"] = "", ["dpi"] = "",
  ["fig-cap"] = "", ["out-width"] = "", ["out-height"] = "", ["editor-font-scale"] = "1",
  ["editor-max-height"] = "", ["editor-quick-suggestions"] = "true", ["editor-word-wrap"] = "true",
  ["editor-code-line-numbers"] = "",
}, "defaults: exact table for html")
tap.eq(utils.buildDefaultCellOptions(true)["editor-font-scale"], "0.5", "defaults: revealjs font scale")
tap.eq(utils.buildDefaultCellOptions(false)["out-width"], "", "defaults: out-width unset")
defaults["context"] = "mutated"
tap.eq(utils.buildDefaultCellOptions(false)["context"], "interactive", "defaults: each call returns a fresh table")

-- mergeCellOptions
tap.eq(utils.mergeCellOptions({}, { label = "'it's'" }).label, "it's", "merge: outer quotes only")
tap.eq(utils.mergeCellOptions({}, { label = '"x"' }).label, "x", "merge: double quotes stripped")
tap.eq(utils.mergeCellOptions({}, { label = "'x\"" }).label, "'x\"", "merge: mismatched quotes kept")
tap.eq(utils.mergeCellOptions({ a = "1", b = "2" }, { b = "3" }), { a = "1", b = "3" },
       "merge: local options override defaults")

-- extractCodeBlockOptions
local code, opts = utils.extractCodeBlockOptions(
  { text = "#| context: setup\n\nx = 1\n#| label: foo" }, utils.buildDefaultCellOptions(false))
tap.eq(code, { "x = 1" }, "extract: code without options or leading blanks")
tap.eq({ opts.context, opts.label }, { "setup", "foo" }, "extract: options anywhere")
tap.eq(opts.results, "markup", "extract: defaults fill the rest")

tap.eq(utils.mergeCellOptions({}, { message = [["Use \"a\"."]], other = [['It''s']], plain = [[a\"b]] }),
       { message = [[Use "a".]], other = [[It's]], plain = [[a\"b]] }, "merge: quotes inside quotes, as in YAML")

-- sliders
do
  local text = "#| label: wait\n#| sliders:\n#|   bins: [5, 50]\n#|   size: [0.5, 4, 0.1]\n#| autorun: true\nhist(bins=20, size=1)"
  local lines, options, sliders = utils.extractCodeBlockOptions({ text = text }, utils.buildDefaultCellOptions(false))
  tap.eq(lines, { "hist(bins=20, size=1)" }, "sliders: their lines aren't code")
  tap.eq(sliders, { { name = "bins", range = "[5, 50]" }, { name = "size", range = "[0.5, 4, 0.1]" } }, "sliders: in the author's order")
  tap.eq({ options.label, options.autorun, options.bins, options.sliders }, { "wait", "true", nil, nil }, "sliders: apart from the options around them")
  local _, _, none = utils.extractCodeBlockOptions({ text = "#| label: x\nx = 1" }, {})
  tap.eq(none, {}, "sliders: none")
end
tap.eq(utils.parseSlider("bins", "[5, 50]"), { name = "bins", min = 5, max = 50 }, "slider: lowest and highest")
tap.eq(utils.parseSlider("size", "[ -0.5,4 , 0.1 ]  # points"), { name = "size", min = -0.5, max = 4, step = 0.1 }, "slider: with a step")
for _, range in ipairs({ "", "50", "[5]", "[50, 5]", "[5, 5]", "[5, 50, 0]", "[5, 50, -1]", "[a, b]", "[1, 2, 3, 4]" }) do
  tap.eq(utils.parseSlider("bins", range), nil, "slider: not " .. range)
end
tap.eq(utils.parseSlider("a b", "[1, 2]"), nil, "slider: not a name")
tap.eq(utils.setsNumber("hist(x, bins = 20)", "bins"), true, "slider: the code has its number")
tap.eq(utils.setsNumber("size = -.5", "size"), true, "slider: any number")
tap.eq(utils.setsNumber("hist(x, nbins=20, bins=n, bins == 3)", "bins"), false, "slider: the code has no number for it")

-- resolveCellDefaults
tap.eq(utils.resolveCellDefaults({ context = "interactive", label = "", autorun = "" }, 3),
       { context = "interactive", label = "unnamed-chunk-3", autorun = "false" }, "defaults: interactive")
tap.eq(utils.resolveCellDefaults({ context = "setup", label = "x", autorun = "" }, 1).autorun, "true",
       "defaults: setup autoruns")
tap.eq(utils.resolveCellDefaults({ context = "interactive", label = "x", autorun = "true" }, 1).autorun, "true",
       "defaults: explicit autorun kept")

tap.eq(utils.resolveCellDefaults({ context = "interactive", label = "ex01", autorun = "", envir = "", exercise = "true" }, 1).envir,
       "ex01", "defaults: an exercise has an environment of its own")
tap.eq(utils.resolveCellDefaults({ context = "interactive", label = "ex01", autorun = "", envir = "global", exercise = "true" }, 1).envir,
       "global", "defaults: unless it names one")
tap.eq(utils.resolveCellDefaults({ context = "interactive", label = "x", autorun = "", envir = "", exercise = "false" }, 1).envir,
       "", "defaults: other cells share theirs")

tap.eq(utils.resolveCellDefaults({ context = "interactive", label = "", autorun = "", envir = "", exercise = "false", inherit = "false" }, 4).envir,
       "unnamed-chunk-4", "defaults: nor does a cell that starts clean")

tap.eq(utils.escapeForAttribute('say "<hi>"'), "say &quot;&lt;hi&gt;&quot;", "escape: safe inside an attribute")

-- helpFor
do
  local exercises = { ex01 = true, ["ex-hint"] = true }
  tap.eq(utils.helpFor("ex01-hint", exercises), { exercise = "ex01", kind = "hint", number = "" }, "help: a hint")
  tap.eq(utils.helpFor("ex01-hint-12", exercises), { exercise = "ex01", kind = "hint", number = "12" }, "help: a numbered hint")
  tap.eq(utils.helpFor("ex01-solution", exercises), { exercise = "ex01", kind = "solution", number = "" }, "help: a solution")
  tap.eq(utils.helpFor("ex-hint-hint", exercises), { exercise = "ex-hint", kind = "hint", number = "" }, "help: the exercise may be called hint")
  tap.eq(utils.helpFor("ex01-check", exercises), { exercise = "ex01", kind = "check", number = "" }, "help: a check")
  tap.eq(utils.helpFor("ex01-mistake", exercises), { exercise = "ex01", kind = "mistake", number = "" }, "help: a mistake")
  tap.eq(utils.helpFor("ex01-mistake-2", exercises), { exercise = "ex01", kind = "mistake", number = "2" }, "help: a numbered mistake")
  tap.eq(utils.helpFor("ex01-setup", exercises), { exercise = "ex01", kind = "setup", number = "" }, "help: a setup")
  for _, label in ipairs({ "ex01", "ex01-setup-1", "ex02-hint", "ex01-hints", "ex01-solution-2", "ex02-check", "ex01-check-1", "hint", "" }) do
    tap.eq(utils.helpFor(label, exercises), nil, "help: not " .. label)
  end
end

-- findExercises
do
  local interactive = function(options)
    options.context = options.context or "interactive"
    options.exercise = options.exercise or ""
    return options
  end
  local cells = {
    interactive({ label = "ex01" }), interactive({ label = "ex01-hint-1" }), interactive({ label = "ex01-solution" }),
    interactive({ label = "clamp" }), interactive({ label = "clamp-check" }),
    interactive({ label = "prose" }),
    interactive({ label = "fig" }), interactive({ label = "fig-setup" }),
    interactive({ label = "alone", exercise = "true" }),
    interactive({ label = "plot", exercise = "false" }), interactive({ label = "plot-check" }),
    interactive({ label = "ex02" }), interactive({ label = "ex020-hint" }),
    interactive({ label = "data", context = "setup" }), interactive({ label = "data-hint" }),
    interactive({ label = "" }), interactive({ label = "-hint" }),
    interactive({ label = "next", ["builds-on"] = "ex01" }), interactive({ label = "auto", context = "output", ["builds-on"] = "ex01" }),
  }
  tap.eq(utils.findExercises(cells, { "prose-solution", "nothing-solution", "" }),
         { ex01 = true, clamp = true, prose = true, alone = true, next = true },
         "exercises: cells that help is named after, or that say so")
  tap.eq(utils.findExercises({ interactive({ label = "", exercise = "true" }) }, {}), { [""] = true },
         "exercises: one without a label counts too, as the page needs its scripts")

  local exercises = { ex01 = true, [""] = true }
  local isExercise = function(options) return utils.isExercise(interactive(options), exercises) end
  tap.eq({ isExercise({ label = "ex01" }), isExercise({ label = "ex02" }), isExercise({ label = "ex02", exercise = "true" }) },
         { true, false, true }, "exercises: found by label or option")
  tap.eq({ isExercise({ label = "ex01", exercise = "false" }), isExercise({ label = "ex01", context = "setup" }), isExercise({ label = "" }) },
         { false, false, false }, "exercises: not against the author's word, nor others without a label")
end

-- startOf
do
  local cells = {
    load = { code = "prices = [3]" },
    ex01 = { exercise = true, code = "?", setup = "a = 1", solution = "b = a" },
    ex02 = { exercise = true, code = "?", solution = "c = b", buildsOn = "ex01" },
    ex03 = { exercise = true, code = "?", setup = "d = 1", buildsOn = "ex02" },
    ex04 = { exercise = true, code = "?", solution = "e = d", buildsOn = "ex03" },
    ex05 = { exercise = true, code = "?", buildsOn = "ex04" },
    ex06 = { exercise = true, code = "?", buildsOn = "load" },
    lost = { exercise = true, code = "?", setup = "e = 1", buildsOn = "nowhere" },
    left = { exercise = true, code = "?", solution = "l", buildsOn = "right" },
    right = { exercise = true, code = "?", solution = "r", buildsOn = "left" },
  }
  local start = function(label)
    local pieces, problem = utils.startOf(label, cells)
    local shown = {}
    for i, piece in ipairs(pieces) do shown[i] = piece.label .. ": " .. piece.code end
    return { table.concat(shown, ", "), problem }
  end
  tap.eq(start("load"), { "" }, "start: nothing")
  tap.eq(start("ex01"), { "ex01-setup: a = 1" }, "start: its setup")
  tap.eq(start("ex03"), { "ex01-setup: a = 1, ex01-solution: b = a, ex02-solution: c = b, ex03-setup: d = 1" }, "start: a chain, then its setup")
  tap.eq(start("ex06"), { "load: prices = [3]" }, "start: another cell")
  tap.eq(start("ex04"), { "ex01-setup: a = 1, ex01-solution: b = a, ex02-solution: c = b, ex03-setup: d = 1",
                          "The exercise `ex04` builds on `ex03`, which has no solution with code." }, "start: no solution to build on")
  tap.eq(start("ex05")[2], start("ex04")[2], "start: the same problem further down")
  tap.eq(start("lost"), { "lost-setup: e = 1", "The exercise `lost` builds on `nowhere`, but no cell has that label." }, "start: no such cell")
  tap.eq(start("left"), { "right-solution: r", "The exercise `right` builds on `left`, which builds on `right` itself." }, "start: a circle")
end

-- isPyodideFormat
tap.eq(utils.isPyodideFormat(function(f) return f == "html" end), false, "format: epub-like html without js")
tap.eq(utils.isPyodideFormat(function(f) return f == "html:js" end), true, "format: html:js")
tap.eq(utils.isPyodideFormat(function(f) return f == "markdown" end), true, "format: markdown")

-- The documented base-url example must give a working index URL: the
-- build-variant folder is appended to base-url, so the example must not
-- already end in it.
do
  local docs = io.open("docs/qpyodide-document-options.qmd"):read("a")
  local example = docs:match('base%-url:%s*"([^"]+)"')
  local indexUrl = utils.buildIndexUrl(example, nil, "full")
  tap.eq(indexUrl:find("/full/full/", 1, true), nil, "docs: base-url example does not double the build folder (" .. indexUrl .. ")")
end
