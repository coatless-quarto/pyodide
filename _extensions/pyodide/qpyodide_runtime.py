"""Python side of quarto-pyodide.

The page's worker writes this file into Pyodide's virtual filesystem and
imports it once at startup as the module `_qpyodide`. It evaluates cell code
in one shared namespace, turns values into MIME bundles, captures matplotlib
figures as PNG images, and formats errors so they point at the cell rather
than at Pyodide's internals.

Everything that needs Pyodide is imported inside the function that uses it,
so the module also imports under plain CPython for unit tests.
"""

import asyncio
import base64
import builtins
import contextlib
import functools
import html
import importlib.abc
import importlib.util
import inspect
import io
import itertools
import json
import math
import linecache
import logging
import os
import re
import reprlib
import signal
import sys
import traceback
import types
import warnings

#: The namespace cells share unless they name another.
GLOBALS = {"__name__": "__main__"}


class Environment(dict):
    """A namespace of its own that can read the shared one, unless it doesn't `inherit`.

    Python asks `__missing__` for names it doesn't find, in functions too.
    """

    inherit = True

    def __missing__(self, name):
        if not self.inherit:
            raise KeyError(name)
        return GLOBALS[name]


#: The namespaces that cells asked for with the `envir` option, by name.
ENVIRONMENTS = {}


def namespace(envir=None):
    """The namespace for a cell's `envir` option."""
    if not envir or envir == "global":
        return GLOBALS
    if envir not in ENVIRONMENTS:
        ENVIRONMENTS[envir] = Environment(__name__="__main__")
    return ENVIRONMENTS[envir]

#: Settings of the run in progress, read by the figure backend's show().
_RUN = {"pixel_ratio": 1.0, "dpi": None}

BACKEND_DIR = "/tmp/qpyodide"
BACKEND_MODULE = "_qpyodide_mpl_backend"

INPUT_CELL_MESSAGE = (
    "input() only works in interactive cells. Assign the value in code instead."
)
INPUT_BROWSER_MESSAGE = (
    "input() needs a newer browser. Update this one, or assign the value in code instead."
)
INTERRUPT_MESSAGE = "Execution interrupted."

# Packages whose traceback frames belong to Pyodide, not to the reader.
INTERNAL_PACKAGES = ("pyodide", "_pyodide")

# Repr methods in the order the page prefers them.
_REPR_METHODS = (
    ("text/html", "_repr_html_"),
    ("text/markdown", "_repr_markdown_"),
    ("text/latex", "_repr_latex_"),
    ("image/svg+xml", "_repr_svg_"),
    ("image/png", "_repr_png_"),
    ("image/jpeg", "_repr_jpeg_"),
)

_BACKEND_SOURCE = """\
# Written by quarto-pyodide: renders figures with Agg and hands them to the page.
from matplotlib.backend_bases import FigureManagerBase
from matplotlib.backends.backend_agg import FigureCanvasAgg

FigureCanvas = FigureCanvasAgg
FigureManager = FigureManagerBase


def show(*args, **kwargs):
    import {runtime} as runtime

    runtime.capture_figures(**runtime._RUN)
"""

_emit = None
# Whether the run in progress may call input().
_allow_input = False
# Asks the page a question; returns a promise of the answer.
_ask = None
# Pyodide's run_sync, or None when this browser cannot pause Python.
_run_sync = None
# The task that runs the current cell, and the calls it is paused in, innermost
# last.
_cell = None
_pauses = []
# Whether the reader pressed Stop during the current run.
_stopping = False
# The page's interrupt flag, and whether Stop waits for an import to end.
_flag = None
_put_off = False
# What the reader typed during the current run, and who answers input() instead
# of the reader while the solution of an exercise runs.
_answers = []
_replay = None
_pending_figure_override = None


def set_emit(fn):
    """Set the callable that receives each display event as a JSON string."""
    global _emit
    _emit = fn


def _send(event):
    if _emit is not None:
        _emit(json.dumps(event))


# --------------------------------------------------------------------------
# Rich display


def _encode(mime, value):
    """Turn one repr result into the string the page expects for its type."""
    if isinstance(value, tuple):
        value = value[0]
    if isinstance(value, (bytes, bytearray)):
        if mime.startswith("image/") and mime != "image/svg+xml":
            return base64.b64encode(bytes(value)).decode("ascii")
        return bytes(value).decode("utf-8")
    if isinstance(value, (dict, list)):
        return json.dumps(value)
    return str(value)


def _plain_repr(obj):
    try:
        return repr(obj)
    except Exception:
        return object.__repr__(obj)


def _is_matplotlib_figure(obj):
    figure_module = sys.modules.get("matplotlib.figure")
    return figure_module is not None and isinstance(obj, figure_module.Figure)


def _room_for(fig, dpi, margin=0.1):
    """The area of a figure in inches, which grows where something, such as long labels, sticks out.

    `None` stands for the figure's own size, which it also keeps when something is far away from it.
    """
    own_dpi = fig.dpi
    try:
        from matplotlib.transforms import Bbox

        # Text does not grow evenly with the resolution, so it has to be the one of the picture.
        fig.dpi = dpi
        fig.draw_without_rendering()
        inner = fig.get_tightbbox()
        width, height = fig.get_size_inches()
        left, bottom, right, top = inner.extents
        area = [
            left - margin if left < 0 else 0,
            bottom - margin if bottom < 0 else 0,
            right + margin if right > width else width,
            top + margin if top > height else height,
        ]
        grown = Bbox.from_extents(*area)
        is_near = grown.width <= 3 * width and grown.height <= 3 * height
        return grown if is_near and area != [0, 0, width, height] else None
    except Exception:
        return None
    finally:
        fig.dpi = own_dpi


def _figure_bundle(fig, pixel_ratio=1.0, dpi=None):
    """PNG of a figure, with its logical size in CSS pixels."""
    base_dpi = dpi or fig.dpi
    scale = min(max(float(pixel_ratio or 1.0), 1.0), 2.0)
    area = _room_for(fig, base_dpi * scale)
    width_in, height_in = area.size if area else fig.get_size_inches()
    buffer = io.BytesIO()
    fig.savefig(buffer, format="png", dpi=base_dpi * scale, bbox_inches=area)
    data = {
        "image/png": base64.b64encode(buffer.getvalue()).decode("ascii"),
        "text/plain": _plain_repr(fig),
    }
    metadata = {"width": int(round(width_in * base_dpi)), "height": int(round(height_in * base_dpi))}
    return data, metadata


def mime_bundle(obj):
    """Return (data, metadata) describing `obj` for display on the page."""
    if _is_matplotlib_figure(obj):
        bundle = _figure_bundle(obj, **_RUN)
        pyplot = sys.modules.get("matplotlib.pyplot")
        if pyplot is not None:
            pyplot.close(obj)
        return bundle

    if _is_from(obj, "narwhals", "DataFrame", "Series"):
        # A wrapper around a table of another library.
        obj = obj.to_native()

    data, metadata = {}, {}
    is_instance = not isinstance(obj, type)

    method = getattr(obj, "_repr_mimebundle_", None) if is_instance else None
    if callable(method):
        # IPython passes include and exclude, and some libraries (rich)
        # require them; older ones accept no arguments.
        try:
            result = method(include=None, exclude=None)
        except TypeError:
            try:
                result = method()
            except Exception:
                result = None
        except Exception:
            result = None
        if isinstance(result, tuple):
            result, extra = result[0], (result[1] if len(result) > 1 else None)
            if isinstance(extra, dict):
                metadata.update(extra)
        if isinstance(result, dict):
            for mime, value in result.items():
                if value is not None:
                    data[mime] = _encode(mime, value)

    if is_instance:
        for mime, name in _REPR_METHODS:
            if mime in data:
                continue
            method = getattr(obj, name, None)
            if not callable(method):
                continue
            try:
                value = method()
            except Exception:
                continue
            if value is not None:
                data[mime] = _encode(mime, value)

    if _is_from(obj, "pyarrow", "Table"):
        data["text/html"] = _pyarrow_html(obj)
    if "text/html" in data and "text/html" not in metadata:
        types = _column_types(obj)
        if types:
            metadata["text/html"] = {"types": types}

    data.setdefault("text/plain", _plain_repr(obj))
    return data, metadata


def display(*objs, raw=False, **kwargs):
    """Show each object in the cell's output, like IPython's display()."""
    for obj in objs:
        if obj is None:
            continue
        if raw:
            data = {mime: _encode(mime, value) for mime, value in dict(obj).items()}
            metadata = {}
        else:
            data, metadata = mime_bundle(obj)
        _send({"type": "display", "data": data, "metadata": metadata})


# --------------------------------------------------------------------------
# Help

#: The page lays out what `_qpyodide_help` reads.
HELP_MIME = "application/vnd.qpyodide.help+json"


class Help:
    """help() with sections instead of text, for everything that can be read that way."""

    def __init__(self, plain):
        self.plain = plain

    def __repr__(self):
        return repr(self.plain)

    def __call__(self, *args, **kwargs):
        shown = None
        # Code that captures what is printed, as checking an answer does, gets the text.
        if len(args) == 1 and not kwargs and sys.stdout is sys.__stdout__:
            try:
                import _qpyodide_help

                shown = _qpyodide_help.read(*args)
            except Exception:  # noqa: BLE001 - any object can come up here
                pass
        if shown is None:
            return self.plain(*args, **kwargs)
        _send({"type": "display", "data": {HELP_MIME: json.dumps(shown)}, "metadata": {}})


# --------------------------------------------------------------------------
# Figures


def capture_figures(pixel_ratio=1.0, dpi=None):
    """Send every open matplotlib figure to the page, then close them all."""
    pyplot = sys.modules.get("matplotlib.pyplot")
    if pyplot is None:
        return
    from matplotlib._pylab_helpers import Gcf

    bundles = []
    try:
        for manager in Gcf.get_all_fig_managers():
            bundles.append(_figure_bundle(manager.canvas.figure, pixel_ratio, dpi))
    finally:
        # Together, as drawing takes a while and slides make room for all of them.
        for data, metadata in bundles:
            _send({"type": "display", "data": data, "metadata": metadata})
    pyplot.close("all")


def _apply_figure_overrides(fig_width, fig_height, dpi):
    """Apply the cell's figure size for one run; return the function that undoes it."""
    global _pending_figure_override
    if fig_width is None and fig_height is None and dpi is None:
        return lambda: None

    saved = {}

    def apply(matplotlib):
        rc = matplotlib.rcParams
        saved["figure.figsize"] = list(rc["figure.figsize"])
        saved["figure.dpi"] = rc["figure.dpi"]
        width, height = rc["figure.figsize"]
        rc["figure.figsize"] = [
            fig_width if fig_width is not None else width,
            fig_height if fig_height is not None else height,
        ]
        if dpi is not None:
            rc["figure.dpi"] = dpi

    matplotlib = sys.modules.get("matplotlib")
    if matplotlib is not None and hasattr(matplotlib, "rcParams"):
        apply(matplotlib)
    else:
        _pending_figure_override = apply

    def restore():
        global _pending_figure_override
        _pending_figure_override = None
        matplotlib = sys.modules.get("matplotlib")
        if saved and matplotlib is not None:
            matplotlib.rcParams.update(saved)

    return restore


# --------------------------------------------------------------------------
# Hooks that run after a library is imported


def _hook_ipython_display(module):
    module.display = display


def _hook_matplotlib(module):
    global _pending_figure_override
    if _pending_figure_override is not None:
        apply, _pending_figure_override = _pending_figure_override, None
        apply(module)


def fit_vega_width(spec):
    """Let a chart fill the output if its author did not choose a width.

    Vega gives each bar or category 20 pixels by default, which leaves a chart
    with a few of them very narrow. It can only stretch single and layered
    charts, not ones made of several panels.
    """
    parts = [spec, *spec.get("layer", [])]
    view = spec.get("config", {}).get("view", {})
    chosen = (
        any("width" in part for part in parts)
        or "discreteWidth" in view
        or "step" in view
        # altair itself always sets 300.
        or view.get("continuousWidth", 300) != 300
    )
    panels = any({"row", "column", "facet"} & set(part.get("encoding", {})) for part in parts)
    if chosen or panels or not ("mark" in spec or "layer" in spec):
        return spec
    return {**spec, "width": "container"}


def _hook_altair(module):
    # The default "universal" template loads vega only after its own script
    # has returned; vega's UMD bundles then register with Monaco's AMD loader
    # instead of creating their globals. "standard" loads them with plain
    # script tags, which the page runs in order with `define.amd` hidden.
    module.renderers.enable("html", template="standard", fullhtml=False)
    to_html = module.renderers.get()
    module.renderers.register(
        "quarto-pyodide", lambda spec, **options: to_html(fit_vega_width(spec), **options)
    )
    module.renderers.enable("quarto-pyodide")

    # altair's own show() imports IPython, which Pyodide does not have.
    # Skip quietly if the class moves: an error here would break the import.
    def show(self, *args, **kwargs):
        display(self)

    mixin = getattr(module, "TopLevelMixin", None)
    if mixin is not None:
        mixin.show = show


def _hook_plotly(module):
    def _repr_mimebundle_(self, include=None, exclude=None, **kwargs):
        return {"text/html": self.to_html(full_html=False, include_plotlyjs="cdn")}

    def show(self, *args, **kwargs):
        display(self)

    module.BaseFigure._repr_mimebundle_ = _repr_mimebundle_
    module.BaseFigure.show = show


def _bokeh_show(obj, *args, **kwargs):
    from bokeh.embed import components
    from bokeh.resources import CDN

    script, div = components(obj)
    display({"text/html": CDN.render_js() + div + script}, raw=True)


def _hook_bokeh(module):
    module.show = _bokeh_show


_IMPORT_HOOKS = {
    "IPython.core.display_functions": _hook_ipython_display,
    "IPython.core.display": _hook_ipython_display,
    "IPython.display": _hook_ipython_display,
    "matplotlib": _hook_matplotlib,
    "altair": _hook_altair,
    "plotly.basedatatypes": _hook_plotly,
    "bokeh.io": _hook_bokeh,
    "bokeh.plotting": _hook_bokeh,
}


class _HookedLoader(importlib.abc.Loader):
    def __init__(self, loader, hook):
        self._loader = loader
        self._hook = hook

    def __getattr__(self, name):
        # Everything else (get_resource_reader, get_source, is_package, ...)
        # is the real loader's, so importlib.resources and inspect still work.
        if name == "_loader":
            raise AttributeError(name)
        return getattr(self._loader, name)

    def create_module(self, spec):
        return self._loader.create_module(spec)

    def exec_module(self, module):
        self._loader.exec_module(module)
        try:
            self._hook(module)
        except Exception:
            # A hook that fails must never break the reader's import.
            pass


class _PostImportFinder(importlib.abc.MetaPathFinder):
    """Runs a hook right after selected modules finish importing."""

    def __init__(self, hooks):
        self._hooks = hooks
        self._busy = set()

    def find_spec(self, fullname, path, target=None):
        if fullname not in self._hooks or fullname in self._busy:
            return None
        self._busy.add(fullname)
        try:
            spec = importlib.util.find_spec(fullname)
        finally:
            self._busy.discard(fullname)
        if spec is None or spec.loader is None:
            return None
        spec.loader = _HookedLoader(spec.loader, self._hooks[fullname])
        return spec


def _install_import_hooks():
    if not any(isinstance(finder, _PostImportFinder) for finder in sys.meta_path):
        sys.meta_path.insert(0, _PostImportFinder(_IMPORT_HOOKS))
    for name, hook in _IMPORT_HOOKS.items():
        if name in sys.modules:
            hook(sys.modules[name])


# --------------------------------------------------------------------------
# Errors and input


def register_source(code, label):
    """Let tracebacks show the cell's own lines, as they do for a file."""
    filename = f"<{label}>"
    # An mtime of None tells linecache.checkcache() to keep the entry.
    linecache.cache[filename] = (len(code), None, code.splitlines(True), filename)


def _internal_dirs():
    """Folders of Pyodide's own packages and of this runtime, ending in a slash."""
    dirs = [BACKEND_DIR + "/"]
    for name in INTERNAL_PACKAGES:
        module = sys.modules.get(name)
        location = getattr(module, "__file__", None)
        if location:
            dirs.append(os.path.dirname(location) + "/")
    return tuple(dirs)


def _strip_internal_frames(summary, cell_filename, internal, seen):
    """Drop frames before the cell and inside Pyodide, here and in every
    exception this one is chained to or groups."""
    if summary is None or id(summary) in seen:
        return
    seen.add(id(summary))
    frames = list(summary.stack)
    start = next(
        (index for index, frame in enumerate(frames) if frame.filename == cell_filename),
        len(frames),
    )
    summary.stack = traceback.StackSummary.from_list(
        [frame for frame in frames[start:] if not frame.filename.startswith(internal)]
    )
    _strip_internal_frames(summary.__cause__, cell_filename, internal, seen)
    _strip_internal_frames(summary.__context__, cell_filename, internal, seen)
    for member in getattr(summary, "exceptions", None) or ():
        _strip_internal_frames(member, cell_filename, internal, seen)


def clean_traceback(exc, label):
    """Format `exc` keeping only frames from cell code and the code it called."""
    summary = traceback.TracebackException(type(exc), exc, exc.__traceback__)
    _strip_internal_frames(summary, f"<{label}>", _internal_dirs(), set())
    return "".join(summary.format()).rstrip("\n")


def error_payload(exc, label):
    """Describe an exception for the page."""
    if isinstance(exc, KeyboardInterrupt):
        return {
            "name": "KeyboardInterrupt",
            "message": INTERRUPT_MESSAGE,
            "traceback": "",
            "interrupted": True,
        }
    return {
        "name": type(exc).__name__,
        "message": str(exc),
        "traceback": clean_traceback(exc, label),
        "interrupted": False,
    }


def unbuffer_stdio():
    """Make stdout and stderr write through, as `python -u` does, so
    print("Working...", end="") reaches the page before the work starts."""
    for name in ("stdout", "stderr"):
        stream = getattr(sys, name)
        if not isinstance(stream, io.TextIOWrapper) or stream.write_through:
            continue
        encoding, errors = stream.encoding, stream.errors
        # Detach rather than drop the old layers: collecting them would
        # close the file descriptor underneath.
        buffered = stream.detach()
        raw = buffered.detach() if hasattr(buffered, "detach") else buffered
        unbuffered = io.TextIOWrapper(raw, encoding=encoding, errors=errors, write_through=True)
        setattr(sys, name, unbuffered)
        setattr(sys, f"__{name}__", unbuffered)


def _find_run_sync():
    """Pyodide's run_sync if Python can pause here, which takes a browser with
    WebAssembly stack switching (JSPI)."""
    try:
        from pyodide.ffi import run_sync

        try:
            from pyodide.ffi import can_run_sync
        except ImportError:
            from pyodide.webloop import can_run_sync
    except ImportError:
        return None
    return run_sync if can_run_sync() else None


def _input(prompt="", /):
    """Pause Python and ask the reader in the cell's output."""
    if _replay is not None:
        return _replay()
    if not _allow_input:
        raise RuntimeError(INPUT_CELL_MESSAGE)
    if _run_sync is None:
        raise RuntimeError(INPUT_BROWSER_MESSAGE)
    answer = _run_sync(_ask(str(prompt)))
    if answer is None:
        raise KeyboardInterrupt
    _answers.append(answer)
    return answer


def install_input(ask):
    """Make input() ask on the page through `ask`."""
    global _ask
    _ask = ask
    builtins.input = _input


# --------------------------------------------------------------------------
# Stop


def interruptible(run_sync):
    """Wrap Pyodide's run_sync so that interrupt() can end the wait."""

    def wrapper(awaitable):
        future = asyncio.ensure_future(awaitable)
        _pauses.append(future)
        try:
            return run_sync(future)
        except asyncio.CancelledError:
            if _stopping:
                raise KeyboardInterrupt from None
            raise
        finally:
            _pauses.remove(future)

    return functools.wraps(run_sync)(wrapper)


def install_interruptible_pauses():
    """Let Stop end time.sleep(), asyncio.run() and everything else that pauses
    Python through run_sync."""
    try:
        from pyodide import ffi, webloop

        webloop.run_sync = ffi.run_sync = interruptible(ffi.run_sync)
    except (ImportError, AttributeError):
        pass


def _importing(frame):
    """Whether `frame` is part of an import."""
    while frame:
        code = frame.f_code
        if code.co_name == "_find_and_load" and code.co_filename == "<frozen importlib._bootstrap>":
            return True
        frame = frame.f_back
    return False


def install_interrupts(flag):
    """Make Stop wait for the end of an import.

    Some packages, pandas for one, can't be imported again after an import that
    was interrupted halfway. `flag` is the page's interrupt flag, which Pyodide
    lowers when it calls the handler. Raised again, it calls the handler again
    a moment later.
    """
    global _flag

    def handler(number, frame):
        global _put_off, _stopping
        if _cell is None:
            # Raised here it would end the event loop's code. The cell looks for
            # it when it starts, or is over already.
            _stopping = True
            return
        _put_off = _importing(frame)
        if not _put_off:
            raise KeyboardInterrupt
        flag.set()

    _flag = flag
    signal.signal(signal.SIGINT, handler)


def _stop_if_put_off():
    """Stop now if the code ended before the flag was seen again."""
    global _put_off
    if _put_off:
        _put_off = False
        _flag.clear()
        raise KeyboardInterrupt


def interrupt():
    """Interrupt the current cell while Python is paused.

    The page's interrupt flag does not work then. Python wakes up in the event
    loop's own code, so the KeyboardInterrupt is raised there and lost.
    """
    global _stopping
    _stopping = True
    waiting = _pauses[-1] if _pauses else _cell
    if waiting is not None:
        waiting.cancel()


# --------------------------------------------------------------------------
# Variables


def _size(obj):
    """The size of a table or an array in words, or None for anything else."""
    shape = getattr(obj, "shape", None)
    if not isinstance(shape, tuple) or not shape:
        return None

    def count(number, thing):
        return f"{number} {thing}" + ("" if number == 1 else "s")

    if len(shape) == 1:
        return count(shape[0], "value")
    if len(shape) == 2 and hasattr(obj, "columns"):
        return f"{count(shape[0], 'row')} × {count(shape[1], 'column')}"
    return " × ".join(map(str, shape))


class _Summary(reprlib.Repr):
    """A repr that fits on a line and never prints a whole table."""

    def __init__(self):
        super().__init__()
        self.maxlevel = 3
        self.maxdict = self.maxset = self.maxfrozenset = 6
        self.maxstring = self.maxother = self.maxlong = 80

    def repr1(self, x, level):
        size = _size(x)
        return f"<{type(x).__name__} {size}>" if size else super().repr1(x, level)

    def repr_dict(self, x, level):
        """The original sorts the keys."""
        if level <= 0:
            return "{...}" if x else "{}"
        parts = [
            f"{self.repr1(key, level - 1)}: {self.repr1(value, level - 1)}"
            for key, value in itertools.islice(x.items(), self.maxdict)
        ]
        if len(x) > self.maxdict:
            parts.append("...")
        return "{" + ", ".join(parts) + "}"


_summary = _Summary()

_FUNCTIONS = (types.FunctionType, types.BuiltinFunctionType, functools._lru_cache_wrapper)


class _Default:
    """The default of an argument, summed up."""

    def __init__(self, value):
        self.value = value

    def __repr__(self):
        return _summary.repr(self.value)


def _signature(obj, **options):
    """What to call this function, method or class with, with short defaults."""
    signature = inspect.signature(obj, **options)
    parameters = [
        each if each.default is each.empty else each.replace(default=_Default(each.default))
        for each in signature.parameters.values()
    ]
    if isinstance(obj, type):
        # Creating an object always returns that object.
        signature = signature.replace(return_annotation=signature.empty)
    return signature.replace(parameters=parameters)


def _arguments(obj):
    """The same as text, or "" if Python can't tell."""
    try:
        return str(_signature(obj))
    except (TypeError, ValueError):
        return ""


def _describe(name, obj):
    """The type and value to list for one variable, or None to leave it out."""
    if name.startswith("_") or isinstance(obj, types.ModuleType):
        return None
    if isinstance(obj, (type, *_FUNCTIONS)):
        # The rest were imported.
        if getattr(obj, "__module__", None) != "__main__":
            return None
        return "class" if isinstance(obj, type) else "function", _arguments(obj)
    if isinstance(obj, types.MethodType):
        return "method", _arguments(obj)
    kind = type(obj).__name__
    size = _size(obj)
    if size:
        return kind, size
    if kind == "LazyFrame":
        return kind, "not collected yet"
    if _is_from(obj, "numpy", "generic") and not isinstance(obj, (str, bytes)):
        # One number, which numpy would show as np.float64(1.5).
        return kind, str(obj)
    text = re.sub(r" at 0x[0-9a-f]+", "", _summary.repr(obj))
    if isinstance(obj, (list, tuple, set, frozenset, dict)) and len(obj) > 6:
        text = f"{len(obj)} items: {text}"
    return kind, " ".join(text.split())


_COLLECTIONS = (list, tuple, dict, set, frozenset)


def _opens_as(obj):
    """How the page can open a value: as a "table", as the "items" that are in it, or None."""
    try:
        if _table_of(obj):
            return "table"
        return "items" if isinstance(obj, _COLLECTIONS) and len(obj) else None
    except Exception:  # noqa: BLE001 - a length may do anything
        return None


def _entry(name, obj, item=False):
    """What a list says about a variable or an `item` of one, or None to leave out a variable."""
    try:
        # Items have no names that say they are private or were imported.
        described = _describe("" if item else name, obj)
    except Exception:  # noqa: BLE001 - a repr may do anything
        described = type(obj).__name__, ""
    if not described and item:
        described = ("class" if isinstance(obj, type) else "function", _arguments(obj)) if callable(obj) else (type(obj).__name__, "")
    if not described:
        return None
    opens = _opens_as(obj)
    return {"name": name, "type": described[0], "value": described[1], **({"opens": opens} if opens else {})}


def variables():
    """What the cells have defined, by name, as a JSON string.

    The shared ones come first. The others say which environment they are in.
    """
    listed = []
    for envir, values in [(None, GLOBALS), *ENVIRONMENTS.items()]:
        for name in sorted(values, key=lambda key: (key.lower(), key)):
            entry = _entry(name, values[name])
            if entry:
                listed.append(entry if envir is None else {**entry, "envir": envir})
    return json.dumps(listed)


def _literal(value):
    """A value as it stands in code, with text in double quotes, or None if it needs more than that."""
    if type(value) is str:
        return json.dumps(value, ensure_ascii=False)
    if type(value) is tuple:
        parts = [_literal(each) for each in value]
        return None if None in parts else f"({', '.join(parts)}{',' if len(parts) == 1 else ''})"
    if value is None or type(value) in (int, bool) or type(value) is float and math.isfinite(value):
        return repr(value)
    return None


def _items(obj, start, most):
    """Up to `most` items of a collection from `start` on, each with its name, what comes around the code for `obj`, and the value.

    A set has no place to find an item at again, so its items have no code.
    """
    if isinstance(obj, dict):
        some = enumerate(itertools.islice(obj.items(), start, start + most), start)
        codes = lambda key, i: ("list(", f".values())[{i}]") if _literal(key) is None else ("", f"[{_literal(key)}]")
        return [(_summary.repr(key), codes(key, i), value) for i, (key, value) in some]
    if isinstance(obj, (set, frozenset)):
        return [("", None, value) for value in itertools.islice(obj, start, start + most)]
    return [(f"[{start + i}]", ("", f"[{start + i}]"), value) for i, value in enumerate(obj[start:start + most])]


def _find(name, path, envir):
    """What the numbers in `path` lead to in a variable, and its code. That is None if it is gone.

    (1, 0) is the first item of the second one.
    """
    values = GLOBALS if envir in (None, "", "global") else ENVIRONMENTS.get(envir, {})
    # Not values[name], which would look in the shared ones as well.
    obj, code = values.get(name), name
    for place in path:
        found = _items(obj, place, 1) if _opens_as(obj) == "items" else []
        if not found or not found[0][1]:
            return None, None
        _, (before, after), obj = found[0]
        code = before + code + after
    return obj, code


def _first_of(start, rows):
    """Where the part starts that has the row `start`, which may be gone since the page last saw it."""
    return max(0, min(start, rows - 1)) // TABLE_ROWS * TABLE_ROWS


def _part_of_items(obj, start, code):
    """Some items of a collection, described like the variables, each with its code."""
    rows = len(obj)
    start = _first_of(start, rows)
    entries = []
    for name, around, value in _items(obj, start, TABLE_ROWS):
        entry = _entry(name, value, item=True)
        if around:
            entry["code"] = around[0] + code + around[1]
        else:
            entry.pop("opens", None)
        entries.append(entry)
    size = f"{rows} item" + ("" if rows == 1 else "s")
    return {"type": type(obj).__name__, "size": size, "rows": rows, "start": start, "count": len(entries), "items": entries}


def look_into(name, path=(), start=0, envir=None, by=-1, down=False):
    """What is in a variable, or at the end of `path` in it, from the row or item `start` on, as a JSON string.

    `code` says how to get that in Python. The rows of a table are in the order
    of the column `by`, up or `down`, if there is one with that number. The
    answer is null if it is gone or doesn't open any more.
    """
    obj, code = _find(name, path, envir)
    opens = _opens_as(obj)
    if not opens:
        return "null"
    try:
        part = _part_of_table(obj, start, by, down, code) if opens == "table" else _part_of_items(obj, start, code)
        return json.dumps({"code": code, **part})
    except Exception as error:  # noqa: BLE001 - what is in it may do anything
        return json.dumps({"error": f"{type(error).__name__}: {error}"})


# --------------------------------------------------------------------------
# Tables

#: How much of a table the page gets at a time.
TABLE_ROWS = 100
TABLE_COLUMNS = 100
TABLE_TEXT = 200


def _is_from(obj, library, *kinds):
    """Whether this is one of the library's kinds of objects, if it is loaded at all."""
    module = sys.modules.get(library)
    found = [getattr(module, kind, None) for kind in kinds]
    return isinstance(obj, tuple(kind for kind in found if kind))


def _table_of(obj):
    """The name of the library a table comes from and the table, or None for anything else."""
    if _is_from(obj, "narwhals", "DataFrame", "Series"):
        # A wrapper around a table of one of the others.
        obj = (obj.to_frame() if _is_from(obj, "narwhals", "Series") else obj).to_native()
    for library in ("pandas", "polars"):
        if _is_from(obj, library, "DataFrame", "Series"):
            return library, obj
    if _is_from(obj, "numpy", "ndarray") and obj.ndim in (1, 2) and obj.size:
        return "numpy", obj
    return ("pyarrow", obj) if _is_from(obj, "pyarrow", "Table") else None


def _pandas_part(obj, start):
    import pandas

    part = obj.iloc[start:start + TABLE_ROWS]
    if isinstance(obj, pandas.Series):
        part = part.to_frame("" if obj.name is None else obj.name)
    shown = part.iloc[:, :TABLE_COLUMNS]
    with pandas.option_context("display.max_colwidth", TABLE_TEXT):
        html = shown.to_html(border=0)
    return part, None if shown.columns.nlevels > 1 else shown.dtypes, html


def _polars_part(obj, start):
    import polars

    part = obj[start:start + TABLE_ROWS]
    if isinstance(obj, polars.Series):
        part = part.to_frame()
    shown = part[:, :TABLE_COLUMNS]
    with polars.Config(
        tbl_rows=-1, tbl_cols=-1, fmt_str_lengths=TABLE_TEXT,
        tbl_hide_dataframe_shape=True, tbl_hide_column_data_types=True,
    ):
        return part, shown.dtypes, shown._repr_html_()


def _column_types(obj):
    """The types of a data frame's columns for the `column-types` option, unless the columns are in groups."""
    if _is_from(obj, "pyarrow", "Table"):
        return [str(kind) for kind in obj.schema.types]
    if _is_from(obj, "pandas", "DataFrame") and obj.columns.nlevels == 1:
        return [str(kind) for kind in obj.dtypes]
    return None


def _pyarrow_html(obj):
    """An Arrow table as pandas would show it: all of it, or the start of a long one and its size."""
    if obj.num_rows <= 60 and obj.num_columns <= TABLE_COLUMNS:
        return _pyarrow_part(obj, 0)[2]
    return f"{_pyarrow_part(obj, 0, 10)[2]}<p>{obj.num_rows} rows × {obj.num_columns} columns</p>"


def _pyarrow_part(obj, start, rows=TABLE_ROWS):
    # It has no HTML of its own, but always comes with pandas.
    import pandas

    part = obj.slice(start, rows)
    shown = part.select(range(min(part.num_columns, TABLE_COLUMNS)))
    # Not to_pandas(), which turns whole numbers next to a gap into decimals.
    values = {i: column.to_pylist() for i, column in enumerate(shown.columns)}
    frame = pandas.DataFrame(values, dtype=object)
    frame.columns = shown.column_names
    with pandas.option_context("display.max_colwidth", TABLE_TEXT):
        return part, shown.schema.types, frame.to_html(border=0, index=False)


def _numpy_part(obj, start, labels=None):
    # numpy has no HTML of its own. Rows and columns get numbers, as in pandas.
    part = obj[start:start + TABLE_ROWS].reshape(-1, 1 if obj.ndim == 1 else obj.shape[1])
    shown = part[:, :TABLE_COLUMNS]

    def text(value):
        cell = f"{value:.6g}" if shown.dtype.kind == "f" else str(value)
        return html.escape(cell if len(cell) <= TABLE_TEXT else cell[:TABLE_TEXT - 3] + "...", quote=False)

    titles = "".join(f"<th>{title}</th>" for title in (["", ""] if obj.ndim == 1 else ["", *range(shown.shape[1])]))
    rows = "".join(
        f"<tr><th>{label}</th>" + "".join(f"<td>{text(value)}</td>" for value in values) + "</tr>"
        for label, values in zip(itertools.count(start) if labels is None else labels, shown)
    )
    types = [shown.dtype] * shown.shape[1]
    return part, types, f"<table><thead><tr>{titles}</tr></thead><tbody>{rows}</tbody></table>"


#: For each library, how to get the rows from `start` on, the types of the
#: columns to show, or None if they are in groups, and those columns as HTML.
_PARTS = {"pandas": _pandas_part, "polars": _polars_part, "pyarrow": _pyarrow_part, "numpy": _numpy_part}


def _pandas_order(column, down):
    return column.reset_index(drop=True).sort_values(ascending=not down, kind="stable").index


def _polars_order(column, down):
    import polars

    if column.dtype.is_float():
        column = column.fill_nan(None)
    rows = polars.int_range(0, len(column), eager=True)
    frame = polars.DataFrame({"by": column, "row": rows})
    return frame.sort("by", "row", descending=[down, False], nulls_last=True)["row"]


def _pyarrow_order(column, down):
    from pyarrow import compute

    order = "descending" if down else "ascending"
    return compute.sort_indices(column, sort_keys=[("", order)], null_placement="at_end")


def _numpy_order(column, down):
    import numpy

    rows = column.argsort(kind="stable")
    if down:
        # Equal ones stay as they were.
        rows = len(column) - 1 - column[::-1].argsort(kind="stable")[::-1]
    gaps = (column != column)[rows]
    return numpy.concatenate([rows[~gaps], rows[gaps]])


#: For each library, how to get a column by its number, the order of the rows
#: that sorts it with gaps last, and the rows with some numbers.
_SORTING = {
    "pandas": (lambda obj, i: obj.iloc[:, i], _pandas_order, lambda obj, rows: obj.iloc[rows]),
    "polars": (lambda obj, i: obj.to_series(i), _polars_order, lambda obj, rows: obj[rows]),
    "pyarrow": (lambda obj, i: obj.column(i), _pyarrow_order, lambda obj, rows: obj.take(rows)),
    "numpy": (lambda obj, i: obj[:, i], _numpy_order, lambda obj, rows: obj[rows]),
}


def _shape(table):
    """How many rows and columns a table has. A series has one column."""
    return table.shape if len(table.shape) > 1 else (len(table), 1)


def _order_of(library, table, by, down):
    """The rows in the order of the column `by`, or None if there is no such column."""
    if not 0 <= by < _shape(table)[1]:
        return None
    column_of, order_of, _ = _SORTING[library]
    column = table if len(table.shape) == 1 else column_of(table, by)
    try:
        return order_of(column, down)
    except Exception:  # noqa: BLE001 - values that don't compare, such as numbers and text
        texts = [str(value) for value in column]
        return sorted(range(len(texts)), key=texts.__getitem__, reverse=down)


def _part_of_table(obj, start, by, down, code):
    """Some rows of a table, in the order of the column `by` if there is one with that number."""
    library, table = _table_of(obj)
    rows = len(obj)
    start = _first_of(start, rows)
    order = _order_of(library, table, by, down)
    if order is None:
        places = list(range(start, min(rows, start + TABLE_ROWS)))
        part, types, markup = _PARTS[library](table, start)
    else:
        shown = order[start:start + TABLE_ROWS]
        places = _values(shown)
        # The rows of the others know their labels, or have none.
        labels = {"labels": shown} if library == "numpy" else {}
        part, types, markup = _PARTS[library](_SORTING[library][2](table, shown), 0, **labels)
    columns = part.shape[1]
    return {
        "type": type(obj).__name__,
        "size": _size(obj),
        "rows": rows,
        "start": start,
        "count": len(part),
        "columns": columns,
        "width": min(columns, TABLE_COLUMNS),
        "types": None if types is None else [str(each) for each in types],
        "html": markup,
        "how": {"places": places, **_how(obj, library, table, code, places, by, down, order)},
    }


def _values(column):
    """A column or an order of any library as a list."""
    if isinstance(column, list):
        return column
    return next(getattr(column, name) for name in ("to_pylist", "to_list", "tolist") if hasattr(column, name))()


# --------------------------------------------------------------------------
# Code for what the reader selects in a table

#: Ways to write code for some columns, for some rows, and for some of both.
_LABELS = "{table}[{columns}]", "{table}.loc[{rows}]", "{table}.loc[{rows}, {columns}]"
_NAMES = "{table}[{columns}]", "{table}.iloc[{rows}]", "{table}[{columns}].iloc[{rows}]"
_NUMBERS = "{table}.iloc[:, {columns}]", "{table}.iloc[{rows}]", "{table}.iloc[{rows}, {columns}]"
_BRACKETS = "{table}[{columns}]", "{table}[{rows}]", "{table}[{rows}, {columns}]"
_GRID = "{table}[:, {columns}]", "{table}[{rows}]", "{table}[{rows}, {columns}]"


def _forms(of_columns, of_rows, of_both):
    """These for one, some, or a range of rows and one or some columns. Lists have brackets of their own."""
    lists = lambda form, rows, columns: form.replace(
        "{rows}", "[{rows}]" if rows == "some" else "{rows}").replace("{columns}", "[{columns}]" if columns == "some" else "{columns}")
    forms = {f"none {columns}": lists(of_columns, "", columns) for columns in ("one", "some")}
    for rows in ("one", "some", "range"):
        forms[f"{rows} none"] = lists(of_rows, rows, "")
        forms.update({f"{rows} {columns}": lists(of_both, rows, columns) for columns in ("one", "some")})
    return forms


def _arrow_forms():
    columns = {"none": "{table}", "one": "{table}[{columns}]", "some": "{table}.select([{columns}])"}
    rows = {"none": "", "one": ".take([{rows}])", "some": ".take([{rows}])", "range": "[{rows}]"}
    forms = {f"{row} {column}": columns[column] + rows[row] for row in rows for column in columns}
    return {**forms, "one one": "{table}[{columns}][{rows}]"}


def _plain(labels):
    """Labels as they stand in code if all are text or whole numbers, or else None."""
    return [_literal(label) for label in labels] if all(type(label) in (int, str) for label in labels) else None


def _how(obj, library, table, code, places, by, down, order):
    """What the page puts together the code for a selection from.

    `forms` are by how many rows and columns there are. In those go the names of
    `rows` and `columns`. A range of rows goes from the name of its first one to
    the one in `ends` for its last one. A series has no columns. `order` is the
    code for the table in the order it is in, or empty if there is none.
    """
    numbers = [str(place) for place in places]
    how = {"rows": numbers, "ends": [str(place + 1) for place in places]}
    width = min(_shape(table)[1], TABLE_COLUMNS)
    is_series = len(obj.shape) == 1
    names = None if is_series or library == "numpy" else _plain(_column_names(table)[:width])
    if names and len(set(_column_names(table))) < len(_column_names(table)):
        names = None
    how["columns"] = [] if is_series else names or [str(i) for i in range(width)]

    if library == "numpy":
        # Two lists would pair up.
        forms = {**_forms(*_GRID), "some some": "{table}[[{rows}]][:, [{columns}]]"}
    elif type(obj) is not type(table) or library == "polars":
        forms = _forms(*(_BRACKETS if names or is_series else _GRID))
    elif library == "pyarrow":
        forms = _arrow_forms()
        if not names:
            how["columns"] = [str(i) for i in range(width)]
    else:
        labels = _plain(table.index[places].tolist()) if table.index.is_unique and (names or is_series) else None
        if labels:
            how["rows"] = how["ends"] = labels
        forms = _forms(*(_LABELS if labels else _NAMES if names or is_series else _NUMBERS))
    how["forms"] = forms

    name = "" if is_series else names[by] if names and order is not None and by < width else None
    how["order"] = "" if order is None or library != "numpy" and name is None else _order_code(obj, library, table, code, name, by, down, order)
    return how


def _column_names(table):
    """The names of a data frame's columns, as a list."""
    return list(getattr(table, "column_names", None) or table.columns)


def _order_code(obj, library, table, code, name, by, down, order):
    """The code that puts all rows in this order: the shortest that does, or nothing."""
    wanted = _values(order)
    for write, sort in _ways_to_sort(obj, library, table, name, by, down):
        try:
            if _values(sort()) == wanted:
                return write(code)
        except Exception:  # noqa: BLE001 - values that don't compare, or have no negative
            continue
    return ""


def _ways_to_sort(obj, library, table, name, by, down):
    """Ways to sort by a column, the usual one first. Each is a function that writes the code, and one that does it and returns the order."""
    def call(method, options, direction):
        given = [name] if name else []
        return lambda code: f"{code}.{method}({', '.join(given + [f'{key}={_literal(value)}' for key, value in {**direction, **options}.items()])})"

    if library == "numpy":
        column = table if len(table.shape) == 1 else table[:, by]
        of = (lambda code: code) if len(table.shape) == 1 else (lambda code: f"{code}[:, {by}]")
        for kind in ({}, {"kind": "stable"}):
            inside = 'kind="stable"' if kind else ""
            if down:
                yield (lambda code, inside=inside: f"{code}[(-{of(code)}).argsort({inside})]"), lambda kind=kind: (-column).argsort(**kind)
            else:
                yield (lambda code, inside=inside: f"{code}[{of(code)}.argsort({inside})]"), lambda kind=kind: column.argsort(**kind)
    elif library == "pyarrow" and type(obj) is type(table):
        direction = "descending" if down else "ascending"
        write = (lambda code: f'{code}.sort_by([({name}, "descending")])') if down else (lambda code: f"{code}.sort_by({name})")
        # This is how the page sorts, too.
        yield write, lambda: _pyarrow_order(table.column(by), direction == "descending")
    elif library == "pandas" and type(obj) is type(table):
        column = (table if name == "" else table.iloc[:, by]).reset_index(drop=True)
        direction = {"ascending": False} if down else {}
        for options in ({}, {"kind": "stable"}):
            yield call("sort_values", options, direction), lambda options=options: column.to_frame("by").sort_values("by", **direction, **options).index
    else:
        # polars, or anything in narwhals, which sorts gaps to the start
        frame = (obj.to_frame() if name == "" else obj[:, [by]]).with_row_index("qpyodide row")
        direction = {"descending": True} if down else {}
        more = [{}, {"nulls_last": True}]
        if type(obj) is type(table) and name:
            more += [{"maintain_order": True}, {"nulls_last": True, "maintain_order": True}]
        for options in more:
            yield call("sort", options, direction), lambda options=options: frame.sort(frame.columns[1], **direction, **options)["qpyodide row"]


def copy_table(name, path=(), envir=None, by=-1, down=False, rows=(), columns=()):
    """An open table as text that spreadsheets take, with a tab between cells and nothing where there are gaps.

    All rows are in the order of the column `by`, if there is one. With the
    numbers of some `rows`, only those are in it, in that order and without a
    title. With those of some `columns`, only those.
    """
    obj, _ = _find(name, path, envir)
    if _opens_as(obj) != "table":
        return ""
    library, table = _table_of(obj)
    column_of, _, take = _SORTING[library]
    rows, columns = list(rows), list(columns)
    chosen = columns or range(_shape(table)[1])
    order = rows or _order_of(library, table, by, down)
    part = table if order is None else take(table, order)
    texts = [[_cell_text(value) for value in _values(part if len(part.shape) == 1 else column_of(part, i))] for i in chosen]
    titles = []
    if len(obj.shape) > 1 and not rows:
        names = range(table.shape[1]) if library == "numpy" else _column_names(table)
        titles = [_cell_text(" ".join(map(str, title)) if isinstance(title, tuple) else title) for title in (names[i] for i in chosen)]
    if library == "pandas" and not rows and not columns:
        # Labels that only count the rows are left out.
        labels = part.index.tolist()
        if part.index.nlevels > 1 or part.index.name is not None or not all(type(label) is int for label in labels):
            texts.insert(0, [_cell_text(" ".join(map(str, label)) if isinstance(label, tuple) else label) for label in labels])
            if titles:
                titles.insert(0, _cell_text(part.index.name))
    lines = [titles] if titles else []
    return "\n".join("\t".join(line) for line in (*lines, *zip(*texts)))


def _cell_text(value):
    """A value as the text for one cell of a spreadsheet."""
    try:
        is_gap = value is None or bool(value != value)
    except Exception:  # noqa: BLE001 - pandas.NA says neither yes nor no
        is_gap = type(value).__name__ == "NAType"
    return "" if is_gap else re.sub(r"[\t\r\n]+", " ", str(value))


# --------------------------------------------------------------------------
# Startup and evaluation


def setup(emit, home_dir, ask=None, interrupt_flag=None):
    """Prepare the interpreter once, right after Pyodide loads."""
    set_emit(emit)

    os.makedirs(BACKEND_DIR, exist_ok=True)
    with open(os.path.join(BACKEND_DIR, BACKEND_MODULE + ".py"), "w") as handle:
        handle.write(_BACKEND_SOURCE.format(runtime=__name__))
    if BACKEND_DIR not in sys.path:
        sys.path.insert(0, BACKEND_DIR)
    os.environ["MPLBACKEND"] = "module://" + BACKEND_MODULE
    # The first import of matplotlib announces that it is building a font cache.
    logging.getLogger("matplotlib.font_manager").setLevel(logging.ERROR)

    builtins.display = display
    if not isinstance(builtins.help, Help):
        builtins.help = Help(builtins.help)
    unbuffer_stdio()
    install_interruptible_pauses()
    install_input(ask)
    if interrupt_flag:
        install_interrupts(interrupt_flag)
    _install_import_hooks()

    os.makedirs(home_dir, exist_ok=True)
    os.environ["HOME"] = home_dir
    os.chdir(home_dir)

    import micropip

    GLOBALS["micropip"] = micropip

    try:
        import pyodide_http
    except ImportError:
        pass
    else:
        pyodide_http.patch_all()


def run(code, label, **options):
    """Run one cell, with the options of _run_cell().

    Not a coroutine itself: the event loop takes a moment to start one, and a
    Stop that comes in before then has to count.
    """
    global _cell, _stopping, _put_off
    _stopping = _put_off = False
    _cell = None
    return _run_cell(code, label, **options)


async def _run_cell(
    code,
    label,
    warning=True,
    fig_width=None,
    fig_height=None,
    dpi=None,
    pixel_ratio=1.0,
    allow_input=False,
    envir=None,
    exercise=False,
    solution=None,
    checks=None,
    mistakes=None,
    setup=None,
    inherit=True,
    part=False,
):
    """Run one cell. Return None on success, or the error as a JSON string.

    Unless it may `inherit`, an environment of its own can't read the shared one.
    An exercise starts from what the pieces of `setup` define: pairs of a label
    and code. If its code is only a `part` of what the cell has, it goes on where the last
    run ended. With the `solution` of an exercise, or the author's `checks` for it, also
    send the page a verdict on the reader's answer.
    """
    from pyodide.code import eval_code_async

    async def evaluate(source, space, name):
        try:
            return await eval_code_async(
                source,
                space,
                filename=f"<{name}>",
                return_mode="last_expr",
                quiet_trailing_semicolon=True,
            )
        finally:
            _stop_if_put_off()

    global _run_sync, _allow_input, _cell
    _run_sync = _find_run_sync()
    _RUN.update(pixel_ratio=pixel_ratio or 1.0, dpi=dpi)
    _allow_input = bool(allow_input)
    _answers.clear()
    register_source(code, label)
    restore_figures = _apply_figure_overrides(fig_width, fig_height, dpi)
    quiet = contextlib.nullcontext() if warning else warnings.catch_warnings()
    space = namespace(envir)
    if space is not GLOBALS:
        space.inherit = inherit
    attempt = None
    try:
        _cell = asyncio.current_task()
        if _stopping:
            raise KeyboardInterrupt
        with quiet:
            if not warning:
                warnings.simplefilter("ignore")
            if exercise:
                # Only pages with exercises have this file.
                import _qpyodide_exercises as exercises

                go_on = part and exercises.has_begun(label, envir)
                prepared = None
                if setup and not go_on:
                    prepared = await exercises.prepare(label, setup, evaluate, inherit)
                attempt = exercises.Attempt(
                    code, label, envir, solution, checks, mistakes, prepared, go_on
                )
            with attempt.listen() if attempt else contextlib.nullcontext():
                result = await evaluate(code, space, label)
            if result is not None:
                display(result)
            if attempt and attempt.checked:
                capture_figures(**_RUN)
                _send({"type": "verdict", **await attempt.verdict(result, evaluate)})
        return None
    except BaseException as exc:  # noqa: BLE001 - every failure goes to the page
        if _stopping and isinstance(exc, asyncio.CancelledError):
            exc = KeyboardInterrupt()
        return json.dumps(error_payload(exc, getattr(exc, "_qpyodide_label", label)))
    finally:
        _cell = None
        if attempt:
            attempt.finish()
        try:
            capture_figures(**_RUN)
        except Exception:
            pass
        restore_figures()
        _RUN.update(pixel_ratio=1.0, dpi=None)
        _allow_input = False
