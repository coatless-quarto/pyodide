"""Unit tests for the Python runtime that runs inside the Pyodide worker.

They run under plain CPython: everything that needs Pyodide itself (code
evaluation, the virtual filesystem) is exercised by the browser tests.
"""

import ast
import asyncio
import base64
import builtins
import contextlib
import io
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import types
import warnings
import unittest

sys.path.insert(
    0, os.path.join(os.path.dirname(__file__), "..", "..", "..", "_extensions", "pyodide")
)

import qpyodide_runtime as rt  # noqa: E402

# The worker gives the two files these names.
sys.modules["_qpyodide"] = rt
import qpyodide_exercises as exercises  # noqa: E402

sys.modules["_qpyodide_exercises"] = exercises

try:
    import matplotlib

    matplotlib.use("agg")
    import matplotlib.pyplot as plt

    HAS_MPL = True
except ImportError:  # pragma: no cover - depends on the machine
    HAS_MPL = False

try:
    import pandas  # noqa: F401 - loaded once, before tests that restore sys.modules

    HAS_PANDAS = True
except ImportError:  # pragma: no cover - depends on the machine
    HAS_PANDAS = False

try:
    import narwhals  # noqa: F401
    import polars  # noqa: F401
    import pyarrow  # noqa: F401

    HAS_OTHER_TABLES = True
except ImportError:  # pragma: no cover - depends on the machine
    HAS_OTHER_TABLES = False


class H:
    def _repr_html_(self):
        return "<b>x</b>"


class M:
    def _repr_mimebundle_(self, include=None, exclude=None):
        return {"text/html": "a"}, {}

    def _repr_html_(self):
        return "b"


class P:
    def _repr_png_(self):
        return b"\x89PNG"


class N:
    def _repr_html_(self):
        return None


class ML:
    def _repr_markdown_(self):
        return "**x**"

    def _repr_latex_(self):
        return "$x$"


class RequiresIncludeExclude:
    # rich's objects declare include and exclude without defaults, as
    # IPython always passes them.
    def _repr_mimebundle_(self, include, exclude, **kwargs):
        return {"text/html": "<table></table>", "text/plain": "table"}


class MimeBundleTests(unittest.TestCase):
    def test_mimebundle_gets_include_and_exclude_like_ipython(self):
        data, _ = rt.mime_bundle(RequiresIncludeExclude())
        self.assertEqual(data["text/html"], "<table></table>")

    def test_mimebundle_without_parameters_still_works(self):
        class Old:
            def _repr_mimebundle_(self):
                return {"text/html": "old"}

        data, _ = rt.mime_bundle(Old())
        self.assertEqual(data["text/html"], "old")

    def test_mime_bundle_plain(self):
        self.assertEqual(rt.mime_bundle(42)[0], {"text/plain": "42"})

    def test_mime_bundle_html(self):
        data = rt.mime_bundle(H())[0]
        self.assertEqual(data["text/html"], "<b>x</b>")
        self.assertIn("text/plain", data)

    def test_mimebundle_wins(self):
        data = rt.mime_bundle(M())[0]
        self.assertEqual(data["text/html"], "a")
        self.assertIn("text/plain", data)

    def test_png_bytes_are_base64(self):
        self.assertEqual(rt.mime_bundle(P())[0]["image/png"], "iVBORw==")

    def test_repr_returning_none_is_omitted(self):
        self.assertNotIn("text/html", rt.mime_bundle(N())[0])

    def test_markdown_and_latex(self):
        self.assertEqual(
            set(rt.mime_bundle(ML())[0]), {"text/markdown", "text/latex", "text/plain"}
        )


class DisplayTests(unittest.TestCase):
    def test_display_emits_json(self):
        out = []
        rt.set_emit(out.append)
        rt.display(H())
        event = json.loads(out[0])
        self.assertEqual(event["type"], "display")
        self.assertEqual(event["data"]["text/html"], "<b>x</b>")

    def test_display_none_emits_nothing(self):
        out = []
        rt.set_emit(out.append)
        rt.display(None)
        self.assertEqual(out, [])

    def test_display_several_objects_in_order(self):
        out = []
        rt.set_emit(out.append)
        rt.display(1, 2)
        self.assertEqual([json.loads(e)["data"]["text/plain"] for e in out], ["1", "2"])


class ErrorTests(unittest.TestCase):
    def test_clean_traceback_keeps_only_cell_frames(self):
        try:
            exec(compile("def f():\n    1/0\nf()", "<cell-x>", "exec"), {})
        except ZeroDivisionError as e:
            tb = rt.clean_traceback(e, "cell-x")
        self.assertIn('File "<cell-x>", line 2', tb)
        self.assertIn("ZeroDivisionError", tb)
        self.assertNotIn("test_runtime.py", tb)

    def test_clean_traceback_syntax_error(self):
        try:
            compile("x = (", "<cell-x>", "exec")
        except SyntaxError as e:
            tb = rt.clean_traceback(e, "cell-x")
        self.assertIn("SyntaxError", tb)
        self.assertIn("<cell-x>", tb)
        self.assertNotIn("test_runtime.py", tb)

    def test_keyboard_interrupt_payload(self):
        self.assertEqual(
            rt.error_payload(KeyboardInterrupt(), "c"),
            {
                "name": "KeyboardInterrupt",
                "message": "Execution interrupted.",
                "traceback": "",
                "interrupted": True,
            },
        )

    def test_error_payload_for_an_ordinary_error(self):
        try:
            exec(compile("1/0", "<c>", "exec"), {})
        except ZeroDivisionError as e:
            payload = rt.error_payload(e, "c")
        self.assertEqual(payload["name"], "ZeroDivisionError")
        self.assertEqual(payload["message"], "division by zero")
        self.assertFalse(payload["interrupted"])
        self.assertIn('File "<c>", line 1', payload["traceback"])


class StandInPyodide:
    """Runs cells through rt.run() with a stand-in for Pyodide's eval_code_async."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.saved_modules = dict(sys.modules)
        self.saved_path = list(sys.path)

    def tearDown(self):
        for name in set(sys.modules) - set(self.saved_modules):
            del sys.modules[name]
        sys.modules.update(self.saved_modules)
        sys.path[:] = self.saved_path

    def run_raw(self, code, label, **options):
        async def eval_code_async(source, globals, filename, **kwargs):
            exec(compile(source, filename, "exec"), globals)

        self.stand_in(eval_code_async)
        return asyncio.run(rt.run(code, label, **options))

    def stand_in(self, eval_code_async):
        pyodide = types.ModuleType("pyodide")
        pyodide_code = types.ModuleType("pyodide.code")
        pyodide_code.eval_code_async = eval_code_async
        pyodide.code = pyodide_code
        sys.modules["pyodide"] = pyodide
        sys.modules["pyodide.code"] = pyodide_code
        rt.set_emit(lambda event: None)

    def run_cell(self, code, label):
        """Run `code` and return the traceback it raised."""
        return json.loads(self.run_raw(code, label))["traceback"]


class InterruptTests(StandInPyodide, unittest.TestCase):
    """Stop while Python is paused, waiting for something."""

    def test_a_cell_that_awaits_ends_as_interrupted(self):
        async def eval_code_async(source, globals, filename, **kwargs):
            await asyncio.sleep(60)

        async def stop_soon():
            cell = asyncio.ensure_future(rt.run("", "c"))
            await asyncio.sleep(0)
            rt.interrupt()
            return await cell

        self.stand_in(eval_code_async)
        self.assertTrue(json.loads(asyncio.run(stop_soon()))["interrupted"])

    def test_a_stop_before_the_first_line_is_not_lost(self):
        ran = []

        async def eval_code_async(source, globals, filename, **kwargs):
            ran.append(source)

        async def stop_at_once(code):
            cell = asyncio.ensure_future(rt.run(code, "c"))
            rt.interrupt()
            return await cell

        async def three_cells():
            return await stop_at_once("first"), await rt.run("second", "c"), await stop_at_once("third")

        self.stand_in(eval_code_async)
        first, second, third = asyncio.run(three_cells())
        self.assertTrue(json.loads(first)["interrupted"])
        self.assertIsNone(second)
        self.assertTrue(json.loads(third)["interrupted"])
        self.assertEqual(ran, ["second"])

    def test_a_cancelled_task_is_an_ordinary_error_without_stop(self):
        async def eval_code_async(source, globals, filename, **kwargs):
            raise asyncio.CancelledError

        self.stand_in(eval_code_async)
        payload = json.loads(asyncio.run(rt.run("", "c")))
        self.assertEqual((payload["name"], payload["interrupted"]), ("CancelledError", False))

    def test_a_paused_call_raises_keyboard_interrupt(self):
        loop = asyncio.new_event_loop()
        self.addCleanup(loop.close)

        def stopped_while_waiting(future):
            rt.interrupt()
            return future.result()

        with self.assertRaises(KeyboardInterrupt):
            rt.interruptible(stopped_while_waiting)(loop.create_future())
        self.assertEqual(rt._pauses, [])

    def test_a_paused_call_returns_what_it_waited_for(self):
        loop = asyncio.new_event_loop()
        self.addCleanup(loop.close)
        future = loop.create_future()
        future.set_result(5)
        self.assertEqual(rt.interruptible(lambda awaited: awaited.result())(future), 5)
        self.assertEqual(rt._pauses, [])


class Flag:
    """Stands in for the page's interrupt flag, which Pyodide looks at now and then."""

    raised = 0

    def set(self):
        self.raised += 1

    def clear(self):
        self.raised = 0


class StopDuringImportTests(StandInPyodide, unittest.TestCase):
    """A package interrupted halfway through its import, like pandas, can't be
    imported again, so Stop waits until the import is over."""

    def setUp(self):
        super().setUp()
        self.addCleanup(signal.signal, signal.SIGINT, signal.getsignal(signal.SIGINT))
        self.flag = Flag()
        rt.install_interrupts(self.flag)
        self.module("stopped_here", "import signal\nsignal.raise_signal(signal.SIGINT)\nwhole = True")
        sys.path.insert(0, self.tmp.name)

    def module(self, name, source):
        with open(os.path.join(self.tmp.name, name + ".py"), "w") as handle:
            handle.write(source)

    def interrupted(self, code):
        error = self.run_raw(code, "c")
        return error is not None and json.loads(error)["interrupted"]

    def test_the_import_finishes_and_then_the_cell_stops(self):
        self.assertTrue(self.interrupted("import stopped_here"))
        self.assertTrue(sys.modules["stopped_here"].whole)

    def test_the_flag_goes_up_again_so_that_later_code_stops(self):
        self.addCleanup(rt.GLOBALS.pop, "flag")
        rt.GLOBALS["flag"] = self.flag
        self.assertTrue(self.interrupted("import stopped_here\nassert flag.raised == 1"))

    def test_an_import_inside_an_import_counts_too(self):
        self.module("outer_one", "import stopped_here\nwhole = True")
        self.assertTrue(self.interrupted("import outer_one"))
        self.assertTrue(sys.modules["outer_one"].whole)

    def test_other_code_stops_at_once(self):
        self.assertTrue(self.interrupted("import signal\nsignal.raise_signal(signal.SIGINT)\nmissed = True"))
        self.assertNotIn("missed", rt.GLOBALS)
        self.assertEqual(self.flag.raised, 0)

    def test_an_import_that_fails_still_counts_as_stopped(self):
        self.module("broken_one", "import stopped_here\n1 / 0")
        self.assertTrue(self.interrupted("import broken_one"))

    def test_a_stop_outside_the_cell_waits_for_it_instead_of_getting_lost(self):
        ran = []

        async def eval_code_async(source, globals, filename, **kwargs):
            ran.append(source)

        async def stop_in_the_event_loop():
            cell = rt.run("", "c")
            signal.raise_signal(signal.SIGINT)
            return await cell

        self.stand_in(eval_code_async)
        self.assertTrue(json.loads(asyncio.run(stop_in_the_event_loop()))["interrupted"])
        self.assertEqual(ran, [])

    def test_a_stop_after_the_end_changes_nothing(self):
        self.assertIsNone(self.run_raw("first = 1", "c"))
        signal.raise_signal(signal.SIGINT)
        rt.interrupt()
        self.assertIsNone(self.run_raw("second = 2", "c"))

    def test_the_next_cell_runs(self):
        self.assertTrue(self.interrupted("import stopped_here"))
        self.assertEqual(self.flag.raised, 0)
        self.assertFalse(self.interrupted("1"))


class WarningOptionTests(StandInPyodide, unittest.TestCase):
    CODE = "import warnings\nwarnings.warn('watch out')"

    def stderr_of(self, **options):
        stream = io.StringIO()
        with contextlib.redirect_stderr(stream):
            self.assertIsNone(self.run_raw(self.CODE, "warn", **options))
        return stream.getvalue()

    def test_warnings_show_by_default(self):
        self.assertIn("UserWarning: watch out", self.stderr_of())

    def test_warning_false_silences_them_for_that_run_only(self):
        filters = list(warnings.filters)
        self.assertEqual(self.stderr_of(warning=False), "")
        self.assertEqual(warnings.filters, filters)


class FigureOverrideTests(unittest.TestCase):
    """fig-width, fig-height and dpi apply to one run and are then undone,
    whether matplotlib was imported before the run or during it."""

    DEFAULTS = {"figure.figsize": [6.4, 4.8], "figure.dpi": 100.0}

    def setUp(self):
        self.saved = sys.modules.get("matplotlib")
        self.addCleanup(self.restore_module)
        self.fake = types.ModuleType("matplotlib")
        self.fake.rcParams = {key: (list(value) if isinstance(value, list) else value) for key, value in self.DEFAULTS.items()}

    def restore_module(self):
        if self.saved is None:
            sys.modules.pop("matplotlib", None)
        else:
            sys.modules["matplotlib"] = self.saved
        rt._pending_figure_override = None

    def test_overrides_apply_and_are_undone_when_matplotlib_is_loaded(self):
        sys.modules["matplotlib"] = self.fake
        restore = rt._apply_figure_overrides(4, None, 50)
        self.assertEqual(self.fake.rcParams, {"figure.figsize": [4, 4.8], "figure.dpi": 50})
        restore()
        self.assertEqual(self.fake.rcParams, self.DEFAULTS)

    def test_overrides_wait_for_matplotlib_to_be_imported_in_the_run(self):
        sys.modules.pop("matplotlib", None)
        restore = rt._apply_figure_overrides(4, 3, None)
        sys.modules["matplotlib"] = self.fake
        rt._hook_matplotlib(self.fake)
        self.assertEqual(self.fake.rcParams["figure.figsize"], [4, 3])
        restore()
        self.assertEqual(self.fake.rcParams, self.DEFAULTS)
        self.assertIsNone(rt._pending_figure_override)


class TracebackDetailTests(StandInPyodide, unittest.TestCase):
    """What a reader needs from a traceback: the code line, every frame of
    their own code, and the causes of a chained or grouped exception."""

    def test_a_cell_frame_shows_its_source_line(self):
        tb = self.run_cell("def f():\n    return 1 / 0\nf()", "source-line")
        self.assertIn('File "<source-line>", line 2, in f\n    return 1 / 0', tb)

    def test_frames_from_a_module_in_the_home_directory_are_kept(self):
        home = os.path.join(self.tmp.name, "home", "pyodide")
        os.makedirs(home)
        with open(os.path.join(home, "helper_qpy.py"), "w") as handle:
            handle.write("def boom():\n    raise ValueError('from helper')\n")
        sys.path.insert(0, home)
        tb = self.run_cell("import helper_qpy\nhelper_qpy.boom()", "home-module")
        self.assertIn("helper_qpy.py", tb)
        self.assertIn("ValueError: from helper", tb)

    def test_frames_from_pyodide_internals_are_dropped(self):
        internals = os.path.join(self.tmp.name, "_pyodide")
        os.makedirs(internals)
        with open(os.path.join(internals, "__init__.py"), "w") as handle:
            handle.write("def call(function):\n    return function()\n")
        sys.path.insert(0, self.tmp.name)
        tb = self.run_cell("import _pyodide\ndef g():\n    1 / 0\n_pyodide.call(g)", "internals")
        self.assertNotIn("_pyodide", tb.replace("import _pyodide", "").replace("_pyodide.call", ""))
        self.assertIn('File "<internals>", line 3, in g', tb)

    def test_a_chained_exception_keeps_its_cause(self):
        code = (
            "def f():\n    1 / 0\n"
            "try:\n    f()\n"
            "except ZeroDivisionError as error:\n    raise RuntimeError('wrapped') from error"
        )
        tb = self.run_cell(code, "chained")
        self.assertIn("ZeroDivisionError: division by zero", tb)
        self.assertIn("direct cause", tb)
        self.assertTrue(tb.endswith("RuntimeError: wrapped"), tb)
        self.assertNotIn("test_runtime.py", tb)

    def test_an_exception_group_keeps_its_members(self):
        tb = self.run_cell("raise ExceptionGroup('many', [ValueError('a'), TypeError('b')])", "group")
        self.assertIn("ExceptionGroup: many", tb)
        self.assertIn("ValueError: a", tb)
        self.assertIn("TypeError: b", tb)
        self.assertNotIn("test_runtime.py", tb)


class UnbufferedStdioTests(unittest.TestCase):
    """print("Working...", end="") must reach the page before a long
    computation, as with `python -u`, not wait for the next newline."""

    NAMES = ("stdout", "stderr", "__stdout__", "__stderr__")

    def setUp(self):
        saved = {name: getattr(sys, name) for name in self.NAMES}

        def restore():
            for name in ("stdout", "stderr"):
                getattr(sys, name).close()
            for name, value in saved.items():
                setattr(sys, name, value)

        self.pipes = {}
        for name in ("stdout", "stderr"):
            read_fd, write_fd = os.pipe()
            os.set_blocking(read_fd, False)
            self.addCleanup(os.close, read_fd)
            self.pipes[name] = read_fd
            stream = io.TextIOWrapper(io.BufferedWriter(io.FileIO(write_fd, "w")), encoding="utf-8", line_buffering=True)
            setattr(sys, name, stream)
            setattr(sys, f"__{name}__", stream)
        self.addCleanup(restore)

    def test_partial_lines_reach_the_device_at_once(self):
        import gc

        rt.unbuffer_stdio()
        gc.collect()
        print("partial", end="")
        print("warn", end="", file=sys.stderr)
        self.assertEqual(os.read(self.pipes["stdout"], 100), b"partial")
        self.assertEqual(os.read(self.pipes["stderr"], 100), b"warn")
        self.assertIs(sys.__stdout__, sys.stdout)


class InputTests(unittest.TestCase):
    def setUp(self):
        self.saved = (builtins.input, rt._ask, rt._run_sync, rt._allow_input)
        self.asked = []
        rt.install_input(self.ask)
        rt._run_sync = lambda answer: answer
        rt._allow_input = True
        self.answer = "Ada"

    def tearDown(self):
        builtins.input, rt._ask, rt._run_sync, rt._allow_input = self.saved

    def ask(self, prompt):
        self.asked.append(prompt)
        return self.answer

    def test_input_returns_the_answer(self):
        self.assertEqual(input("Name? "), "Ada")
        self.assertEqual(input(), "Ada")
        self.assertEqual(input(3), "Ada")
        self.assertEqual(self.asked, ["Name? ", "", "3"])

    def test_an_empty_answer_is_an_empty_string(self):
        self.answer = ""
        self.assertEqual(input(), "")

    def test_stop_while_waiting_interrupts(self):
        self.answer = None
        with self.assertRaises(KeyboardInterrupt):
            input()

    def test_cells_without_a_place_to_type_explain(self):
        rt._allow_input = False
        with self.assertRaisesRegex(RuntimeError, r"^input\(\) only works in interactive cells\."):
            input()
        self.assertEqual(self.asked, [])

    def test_browsers_that_cannot_pause_python_explain(self):
        rt._run_sync = None
        with self.assertRaisesRegex(RuntimeError, r"^input\(\) needs a newer browser\."):
            input()
        self.assertEqual(self.asked, [])


class HookTests(unittest.TestCase):
    def fit(self, **spec):
        view = {"continuousWidth": 300, "continuousHeight": 300}
        return rt.fit_vega_width({"config": {"view": view}, **spec})

    def test_a_chart_without_a_width_fills_the_output(self):
        for spec in ({"mark": "bar"}, {"layer": [{"mark": "bar"}, {"mark": "text"}]}):
            self.assertEqual(self.fit(**spec), {**self.fit(**spec), "width": "container"})
            self.assertEqual(self.fit(**spec)["width"], "container")

    def test_a_chart_keeps_the_size_its_author_chose(self):
        self.assertEqual(self.fit(mark="bar", width=120)["width"], 120)
        self.assertEqual(self.fit(mark="bar", width={"step": 40})["width"], {"step": 40})
        self.assertNotIn("width", self.fit(layer=[{"mark": "bar", "width": 200}]))
        for view in ({"continuousWidth": 500}, {"continuousWidth": 300, "discreteWidth": 90}, {"step": 12}):
            self.assertNotIn("width", rt.fit_vega_width({"mark": "bar", "config": {"view": view}}))

    def test_charts_vega_cannot_stretch_are_left_alone(self):
        facet = {"encoding": {"column": {"field": "a"}}}
        for spec in ({"hconcat": []}, {"facet": {}, "spec": {"mark": "bar"}}, {"mark": "bar", **facet}):
            self.assertNotIn("width", self.fit(**spec))

    def test_altair_uses_the_standard_html_template(self):
        # The universal template loads vega only after its script returns, and
        # vega then registers with Monaco's AMD loader instead of creating its
        # globals. The standard template loads it with plain script tags.
        calls = []
        renderers = {"html": lambda spec, **options: {"text/html": (spec, options)}}

        class Renderers:
            def enable(self, *args, **kwargs):
                calls.append((args, kwargs))

            def get(self):
                return renderers["html"]

            def register(self, name, renderer):
                renderers[name] = renderer

        class Altair:
            renderers = Renderers()

        rt._hook_altair(Altair())
        self.assertEqual(calls[0], (("html",), {"template": "standard", "fullhtml": False}))
        self.assertEqual(calls[1], (("quarto-pyodide",), {}))
        spec, options = renderers["quarto-pyodide"]({"mark": "bar"}, embed_options={})["text/html"]
        self.assertEqual((spec["width"], options), ("container", {"embed_options": {}}))

    def test_altair_show_displays_the_chart(self):
        # altair's own show() imports IPython, which Pyodide does not have.
        class TopLevelMixin:
            def show(self):
                raise ModuleNotFoundError("No module named 'IPython'")

        class Chart(TopLevelMixin):
            def _repr_html_(self):
                return "<div class='chart'></div>"

        class Renderers:
            def enable(self, *args, **kwargs):
                pass

            def get(self):
                pass

            def register(self, name, renderer):
                pass

        class Altair:
            renderers = Renderers()

        Altair.TopLevelMixin = TopLevelMixin
        out = []
        rt.set_emit(out.append)
        rt._hook_altair(Altair())
        Chart().show()
        self.assertEqual(json.loads(out[0])["data"]["text/html"], "<div class='chart'></div>")


class ImportHookTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.saved_path = list(sys.path)
        self.saved_meta_path = list(sys.meta_path)
        self.saved_modules = dict(sys.modules)

    def tearDown(self):
        sys.path[:] = self.saved_path
        sys.meta_path[:] = self.saved_meta_path
        for name in set(sys.modules) - set(self.saved_modules):
            del sys.modules[name]

    def test_hooked_loader_exposes_the_real_loaders_methods(self):
        class Loader:
            def create_module(self, spec):
                return None

            def exec_module(self, module):
                pass

            def get_resource_reader(self, name):
                return "reader for " + name

        hooked = rt._HookedLoader(Loader(), lambda module: None)
        self.assertEqual(hooked.get_resource_reader("pkg"), "reader for pkg")

    def test_hooked_loader_can_be_copied(self):
        import copy

        hooked = rt._HookedLoader(object(), lambda module: None)
        self.assertIs(copy.copy(hooked)._loader, hooked._loader)

    def test_finder_runs_the_hook_and_keeps_package_data_readable(self):
        package = os.path.join(self.tmp.name, "qpy_hooked_pkg")
        os.makedirs(package)
        with open(os.path.join(package, "__init__.py"), "w") as handle:
            handle.write("VALUE = 1\n")
        with open(os.path.join(package, "data.txt"), "w") as handle:
            handle.write("hello")
        sys.path.insert(0, self.tmp.name)
        hooked = []
        sys.meta_path.insert(0, rt._PostImportFinder({"qpy_hooked_pkg": hooked.append}))

        import importlib
        import importlib.resources

        module = importlib.import_module("qpy_hooked_pkg")
        self.assertEqual(hooked, [module])
        self.assertEqual(module.VALUE, 1)
        text = importlib.resources.files("qpy_hooked_pkg").joinpath("data.txt").read_text()
        self.assertEqual(text, "hello")


@unittest.skipUnless(HAS_MPL, "matplotlib is not installed")
class FigureTests(unittest.TestCase):
    def tearDown(self):
        plt.close("all")

    def test_capture_figures_reports_logical_size(self):
        out = []
        rt.set_emit(out.append)
        plt.figure(figsize=(4, 2), dpi=50)
        rt.capture_figures(pixel_ratio=2)
        event = json.loads(out[0])
        self.assertEqual(event["metadata"], {"width": 200, "height": 100})
        self.assertTrue(event["data"]["image/png"])
        self.assertEqual(plt.get_fignums(), [])

    def shown(self, fig, ratio=1):
        """The size that a figure has on the page, and its picture."""
        data, size = rt._figure_bundle(fig, pixel_ratio=ratio)
        return size, plt.imread(io.BytesIO(base64.b64decode(data["image/png"])))

    def test_a_figure_that_fits_keeps_its_size(self):
        fig, ax = plt.subplots(figsize=(4, 3), dpi=50)
        ax.plot([1, 2, 3])
        ax.set_title("It fits")
        size, picture = self.shown(fig, ratio=2)
        self.assertEqual(size, {"width": 200, "height": 150})
        self.assertEqual(picture.shape[:2], (300, 400))

    def test_a_figure_grows_for_long_labels(self):
        fig, ax = plt.subplots(figsize=(4, 3), dpi=50)
        ax.bar(["Adelie penguins", "Gentoo penguins"], [1, 2])
        ax.tick_params(axis="x", rotation=90)
        size, picture = self.shown(fig, ratio=2)
        self.assertEqual(fig.dpi, 50)
        self.assertEqual(size["width"], 200)
        self.assertGreater(size["height"], 170)
        self.assertAlmostEqual(picture.shape[0], size["height"] * 2, delta=2)
        # White space below the last label
        rows = [y for y, row in enumerate(picture) if (row[:, :3] < 0.98).any()]
        self.assertGreaterEqual(len(picture) - 1 - rows[-1], 6)

    def test_a_figure_grows_for_a_legend_beside_it(self):
        fig, ax = plt.subplots(figsize=(4, 3), dpi=50)
        ax.plot([1, 2, 3], label="A line with a long name")
        ax.legend(loc="center left", bbox_to_anchor=(1.02, 0.5))
        size, _ = self.shown(fig)
        self.assertGreater(size["width"], 250)
        self.assertEqual(size["height"], 150)

    def test_a_figure_does_not_grow_for_something_far_away(self):
        fig, ax = plt.subplots(figsize=(4, 3), dpi=50)
        ax.set_xlim(0, 10)
        ax.text(9000, 0.5, "Lost")
        size, _ = self.shown(fig)
        self.assertEqual(size, {"width": 200, "height": 150})

    def test_figure_as_a_value_becomes_png_and_closes(self):
        fig = plt.figure()
        data, _ = rt.mime_bundle(fig)
        self.assertIn("image/png", data)
        self.assertEqual(plt.get_fignums(), [])


class VariablesTests(unittest.TestCase):
    """What the page lists under "Python variables"."""

    def setUp(self):
        before = dict(rt.GLOBALS)
        rt.GLOBALS.clear()
        rt.GLOBALS["__name__"] = "__main__"
        self.addCleanup(lambda: (rt.GLOBALS.clear(), rt.GLOBALS.update(before)))

    def listed(self, code):
        exec(code, rt.GLOBALS)
        return {v["name"]: (v["type"], v["value"]) for v in json.loads(rt.variables())}

    def test_lists_values_by_name(self):
        listed = self.listed("b = 'hi'\nA = 1.5\nc = None")
        self.assertEqual(list(listed), ["A", "b", "c"])
        self.assertEqual(listed["b"], ("str", "'hi'"))
        self.assertEqual(listed["A"], ("float", "1.5"))
        self.assertEqual(listed["c"], ("NoneType", "None"))

    def test_leaves_out_what_the_reader_did_not_make(self):
        code = "import os, json as j\nfrom os.path import join\nfrom json import JSONDecoder\n_ = 1\n_hidden = 2\nx = 3"
        self.assertEqual(list(self.listed(code)), ["x"])

    def test_functions_show_their_arguments_and_classes_are_listed(self):
        listed = self.listed("def f(a, b=2): pass\nclass K: pass")
        self.assertEqual(listed["f"], ("function", "(a, b=2)"))
        self.assertEqual(listed["K"], ("class", "()"))

    def test_every_kind_of_function_shows_its_arguments(self):
        listed = self.listed('''
import functools
from functools import reduce
from inspect import cleandoc
cached = functools.lru_cache(lambda n: n)
class Point:
    def __init__(self, x: int, y=0) -> None: pass
    def move(self, by): pass
move = Point(1).move
async def later(url): pass
''')
        self.assertEqual(listed, {
            "cached": ("function", "(n)"),
            "later": ("function", "(url)"),
            "move": ("method", "(by)"),
            "Point": ("class", "(x: int, y=0)"),
        })

    def test_long_defaults_of_arguments_are_cut_short(self):
        listed = self.listed('''
class DataFrame:
    shape, columns = (3, 1), ["a"]
    def __repr__(self): raise AssertionError("slow")
def f(data=DataFrame(), many=list(range(100)), *, limit=5): pass
''')
        self.assertEqual(listed["f"][1], "(data=<DataFrame 3 rows × 1 column>, many=[0, 1, 2, 3, 4, 5, ...], *, limit=5)")

    def test_long_values_are_cut_short(self):
        listed = self.listed("many = list(range(1000))\ntext = 'x' * 10**6\nbig = 10**5000\nd = {'b': 1, 'a': 2}\nwide = dict.fromkeys('hgfedcba')")
        self.assertEqual(listed["many"], ("list", "1000 items: [0, 1, 2, 3, 4, 5, ...]"))
        self.assertLess(len(listed["text"][1]), 100)
        self.assertLess(len(listed["big"][1]), 100)
        self.assertEqual(listed["d"], ("dict", "{'b': 1, 'a': 2}"))
        self.assertEqual(listed["wide"][1], "8 items: {'h': None, 'g': None, 'f': None, 'e': None, 'd': None, 'c': None, ...}")

    def test_tables_and_arrays_show_their_size_without_printing_them(self):
        code = """
class Table:
    def __init__(self, *shape): self.shape = shape
    def __repr__(self): raise AssertionError("slow")
class DataFrame(Table):
    columns = ["a"]
df, matrix, vector, inside = DataFrame(344, 8), Table(3, 4), Table(1), [Table(2, 2)]
"""
        listed = self.listed(code)
        self.assertEqual(listed["df"], ("DataFrame", "344 rows × 8 columns"))
        self.assertEqual(listed["matrix"], ("Table", "3 × 4"))
        self.assertEqual(listed["vector"], ("Table", "1 value"))
        self.assertEqual(listed["inside"], ("list", "[<Table 2 × 2>]"))

    def test_objects_that_print_badly_do_no_harm(self):
        code = """
class Broken:
    def __repr__(self): raise RuntimeError("no")
class Lines:
    def __repr__(self): return "one\\n   two"
class Plain: pass
broken, lines, plain = Broken(), Lines(), Plain()
"""
        listed = self.listed(code)
        self.assertEqual(listed["broken"][0], "Broken")
        self.assertEqual(listed["lines"], ("Lines", "one two"))
        self.assertNotIn("0x", listed["plain"][1])


class ListTests(unittest.TestCase):
    """What the page shows of a list or something like it that the reader opens."""

    def setUp(self):
        before = dict(rt.GLOBALS)
        rt.GLOBALS.clear()
        rt.GLOBALS["__name__"] = "__main__"
        self.addCleanup(lambda: (rt.GLOBALS.clear(), rt.GLOBALS.update(before), rt.ENVIRONMENTS.clear()))

    def define(self, code, envir=None):
        exec(code, rt.namespace(envir))

    def look(self, name, *path, **options):
        return json.loads(rt.look_into(name, path, **options))

    def items(self, *args, **options):
        return [(each["name"], each["type"], each["value"], each.get("opens")) for each in self.look(*args, **options)["items"]]

    def test_the_list_says_what_opens(self):
        self.define("a, b, c, d, e, n, t = [1], (1,), {1}, {'k': 1}, [], 1, 'text'")
        listed = {each["name"]: each.get("opens") for each in json.loads(rt.variables())}
        self.assertEqual(listed, {"a": "items", "b": "items", "c": "items", "d": "items", "e": None, "n": None, "t": None})

    def test_items_look_like_variables(self):
        self.define("import math\ndef f(x): pass\nx = [1, 'two', [3, 4], None, f, math, len]")
        shown = self.look("x")
        self.assertEqual({key: shown[key] for key in shown if key != "items"},
                         {"code": "x", "type": "list", "size": "7 items", "rows": 7, "start": 0, "count": 7})
        self.assertEqual(self.items("x"), [
            ("[0]", "int", "1", None), ("[1]", "str", "'two'", None), ("[2]", "list", "[3, 4]", "items"), ("[3]", "NoneType", "None", None),
            ("[4]", "function", "(x)", None), ("[5]", "module", "", None), ("[6]", "function", "(obj, /)", None),
        ])
        self.define("one = [1]")
        self.assertEqual(self.look("one")["size"], "1 item")

    def test_they_open_too_and_say_how_to_get_them(self):
        self.define("config = {'sizes': (1, [2, {'deep': 5}]), 3: 'x'}")
        self.assertEqual(self.items("config"), [("'sizes'", "tuple", "(1, [2, {'deep': 5}])", "items"), ("3", "str", "'x'", None)])
        deep = self.look("config", 0, 1, 1)
        self.assertEqual(deep["code"], 'config["sizes"][1][1]')
        self.assertEqual(self.items("config", 0, 1, 1), [("'deep'", "int", "5", None)])

    def test_items_come_with_their_code(self):
        self.define("import datetime\nx = [1, {'a b': 2}]\nd = {'k' * 90: 1, datetime.date(2026, 1, 2): [5], (1, 'a'): 3}\ns = {4}")
        self.assertEqual([each["code"] for each in self.look("x")["items"]], ["x[0]", "x[1]"])
        self.assertEqual(self.look("x", 1)["items"][0]["code"], 'x[1]["a b"]')
        codes = [each["code"] for each in self.look("d")["items"]]
        self.assertEqual(codes, [f'd["{"k" * 90}"]', "list(d.values())[1]", 'd[(1, "a")]'])
        self.assertEqual([eval(code, rt.GLOBALS) for code in codes], [1, [5], 3])
        self.assertEqual(self.look("d", 1)["code"], "list(d.values())[1]")
        self.assertNotIn("code", self.look("s")["items"][0])

    def test_sets_have_no_order_to_open_them_by(self):
        self.define("s = {(1, 2)}")
        self.assertEqual(self.items("s"), [("", "tuple", "(1, 2)", None)])
        self.assertIsNone(self.look("s", 0))

    def test_a_long_one_comes_in_parts(self):
        self.define("x = list(range(250))\nd = dict.fromkeys(range(250))")
        for name in "xd":
            shown = self.look(name, start=120)
            self.assertEqual((shown["rows"], shown["start"], shown["count"]), (250, 100, 100))
            self.assertIn("100", shown["items"][0]["name"])
            self.assertEqual(self.look(name, start=900)["start"], 200)

    def test_what_is_gone_or_does_not_open(self):
        self.define("x, n = [[1], 2], 1")
        for args in (("nope",), ("n",), ("x", 1), ("x", 5), ("x", 0, 0), ("n", 0)):
            self.assertIsNone(self.look(*args))
        self.define("x = [[1]]", "ex01")
        self.assertEqual(self.look("x", 0, envir="ex01")["code"], "x[0]")
        self.assertIsNone(self.look("n", envir="ex01"), "that is one of the shared ones")

    def test_odd_items_do_no_harm(self):
        self.define("""
class Broken:
    def __repr__(self): raise RuntimeError("no")
class Rude(list):
    def __len__(self): raise RuntimeError("no")
x = [Broken(), Rude([1])]
x.append(x)
""")
        items = self.items("x")
        self.assertEqual([each[1] for each in items], ["Broken", "Rude", "list"])
        self.assertEqual(self.look("x", 2, 2)["code"], "x[2][2]")

    @unittest.skipUnless(HAS_MPL, "numpy is not installed")
    def test_arrays_open_as_tables(self):
        self.define("""
import numpy as np
v, m = np.array([0.1 + 0.2, np.nan, -1, 3]), np.arange(6).reshape(2, 3)
t, cube, none, x = np.array(["<b>", "a"]), np.ones((2, 2, 2)), np.array([]), np.float64(1.5)
nested = {"v": v}
""")
        listed = {each["name"]: (each["value"], each.get("opens")) for each in json.loads(rt.variables())}
        self.assertEqual([listed[name][1] for name in ("v", "m", "t", "cube", "none", "x")], ["table"] * 3 + [None, None, None])
        self.assertEqual(listed["x"][0], "1.5")
        cells = lambda *args, **options: re.findall(r"<td>(.*?)</td>", self.look(*args, **options)["html"])
        self.assertEqual(cells("v"), ["0.3", "nan", "-1", "3"])
        self.assertEqual(cells("v", by=0), ["-1", "0.3", "3", "nan"])
        self.assertEqual(cells("v", by=0, down=True), ["3", "0.3", "-1", "nan"])
        self.assertEqual(cells("t", by=0), ["a", "&lt;b&gt;"][::-1])
        shown = self.look("m", by=2, down=True)
        self.assertEqual((shown["type"], shown["size"], shown["columns"], shown["types"]), ("ndarray", "2 × 3", 3, ["int64"] * 3))
        self.assertEqual(re.findall(r"<th>(.*?)</th>", shown["html"]), ["", "0", "1", "2", "1", "0"])
        self.assertEqual(cells("m", by=2, down=True), ["3", "4", "5", "0", "1", "2"])
        self.assertEqual(self.look("nested", 0)["code"], 'nested["v"]')


@unittest.skipUnless(HAS_PANDAS, "pandas is not installed")
class TableTests(unittest.TestCase):
    """What the page shows of a table that the reader opens."""

    def setUp(self):
        before = dict(rt.GLOBALS)
        rt.GLOBALS.clear()
        rt.GLOBALS["__name__"] = "__main__"
        self.addCleanup(lambda: (rt.GLOBALS.clear(), rt.GLOBALS.update(before), rt.ENVIRONMENTS.clear()))
        self.define("import pandas as pd")

    def define(self, code, envir=None):
        exec(code, rt.namespace(envir))

    def table(self, name, envir="", start=0, **sort):
        return json.loads(rt.look_into(name, (), start, envir, **sort))

    def rows(self, table):
        return [re.sub(r"<.*?>|\s+", " ", row).split() for row in re.findall(r"(?s)<tr.*?</tr>", table["html"])]

    def test_the_list_says_what_can_be_opened(self):
        self.define("df = pd.DataFrame({'a': [1]})\none = df['a']\nn = 1\nk = pd.DataFrame\nd = {'df': df}")
        listed = {each["name"]: each.get("opens") for each in json.loads(rt.variables())}
        self.assertEqual(listed, {"df": "table", "one": "table", "n": None, "d": "items"})
        self.assertEqual(json.loads(rt.look_into("d", (0,)))["code"], 'd["df"]')

    def test_a_small_table_comes_whole(self):
        self.define("df = pd.DataFrame({'name': ['<b>', 'x'], 'n': [1.5, None]})")
        table = self.table("df")
        self.assertEqual(self.rows(table), [["name", "n"], ["0", "&lt;b&gt;", "1.5"], ["1", "x", "NaN"]])
        self.assertEqual((table["type"], table["size"]), ("DataFrame", "2 rows × 2 columns"))
        self.assertEqual((table["start"], table["count"], table["rows"]), (0, 2, 2))
        self.assertEqual(table["columns"], 2)
        self.assertEqual(table["types"][1], "float64")

    def test_a_long_one_comes_in_parts(self):
        self.define("df = pd.DataFrame({'n': range(250)})")
        for start, part in ((0, (0, 100)), (100, (100, 100)), (199, (100, 100)), (200, (200, 50)), (300, (200, 50)), (-1, (0, 100))):
            table = self.table("df", start=start)
            self.assertEqual((table["start"], table["count"]), part)
            rows = self.rows(table)[1:]
            self.assertEqual((rows[0], len(rows)), ([str(part[0])] * 2, part[1]))

    def test_a_wide_one_is_cut_off(self):
        self.define("df = pd.DataFrame([range(1000)])")
        table = self.table("df")
        self.assertEqual((table["columns"], table["width"], len(table["types"]), len(self.rows(table)[0])), (1000, 100, 100, 100))

    def test_long_text_and_many_rows_are_not_abbreviated(self):
        self.define("df = pd.DataFrame({'t': ['x' * 150] * 90})")
        self.assertEqual(self.table("df")["html"].count("x" * 150), 90)

    def test_a_column_sorts_all_rows_which_keep_their_labels(self):
        self.define("df = pd.DataFrame({'n': [3, 1, None, 2, 1], 't': ['b', 'c', None, 'a', 'c']})\nlong = pd.DataFrame({'n': range(250, 0, -1)})")
        labels = lambda name="df", **sort: [row[0] for row in self.rows(self.table(name, **sort))[1:]]
        self.assertEqual(labels(by=0), ["1", "4", "3", "0", "2"])
        self.assertEqual(labels(by=0, down=True), ["0", "3", "1", "4", "2"], "gaps last, and equal ones as they were")
        self.assertEqual(labels(by=1, down=True), ["1", "4", "0", "3", "2"])
        self.assertEqual(labels(), ["0", "1", "2", "3", "4"], "the table itself is as it was")
        self.assertEqual(labels(by=2), ["0", "1", "2", "3", "4"], "a column that is gone")
        self.assertEqual(labels("long", start=100, by=0)[0], "149")

    def test_each_kind_of_column_sorts_somehow(self):
        self.define("""
df = pd.DataFrame({"mixed": [2, "a", 10], "lists": [[2], [1, 5], [1]], "same": pd.Categorical(["low", "high", "mid"], ["low", "mid", "high"], ordered=True)})
df.columns = ["x", "x", "x"]
s = pd.Series([2, 3, 1], index=["b", "b", "b"], name="n")
""")
        order = lambda name, **sort: [row[-1] for row in self.rows(self.table(name, **sort))[1:]]
        self.assertEqual([order("df", by=by) for by in range(3)], [["mid", "low", "high"], ["mid", "high", "low"], ["low", "mid", "high"]])
        self.assertEqual(order("s", by=0), ["1", "2", "3"])

    def test_a_series_has_one_column(self):
        self.define("s = pd.Series([1, 2], name='n')\nt = pd.Series([3])")
        self.assertEqual(self.rows(self.table("s")), [["n"], ["0", "1"], ["1", "2"]])
        self.assertEqual((self.table("s")["type"], self.table("s")["size"]), ("Series", "2 values"))
        self.assertEqual(self.rows(self.table("t")), [[], ["0", "3"]])

    def test_groups_of_columns_have_no_types(self):
        self.define("df = pd.DataFrame([[1, 2]], columns=pd.MultiIndex.from_tuples([('a', 'x'), ('a', 'y')]))")
        self.assertIsNone(self.table("df")["types"])

    def test_an_empty_table_is_one_too(self):
        self.define("df = pd.DataFrame({'a': []})")
        self.assertEqual((self.table("df")["start"], self.table("df")["count"]), (0, 0))

    def test_comes_from_the_environment_it_was_listed_in(self):
        self.define("df = pd.DataFrame({'a': [1]})")
        self.define("df = pd.DataFrame({'a': [2]})", "ex01")
        self.assertEqual(self.rows(self.table("df", "ex01"))[1], ["0", "2"])
        self.assertIsNone(self.table("pd", "ex01"), "that is a module of another one")
        self.assertIsNone(self.table("df", "ex02"))
        self.assertNotIn("ex02", rt.ENVIRONMENTS)

    def test_what_is_gone_or_no_table_any_more(self):
        self.define("n = 1")
        self.assertIsNone(self.table("n"))
        self.assertIsNone(self.table("nope"))

    @unittest.skipUnless(HAS_OTHER_TABLES, "polars, narwhals and pyarrow are not installed")
    def test_tables_of_other_libraries_open_too(self):
        self.define('''
import narwhals as nw, narwhals.stable.v1 as nw1, polars as pl, pyarrow as pa
data = {"n": range(150), "t": ["<b>"] * 149 + [None]}
bare = {"pandas": pd.DataFrame(data), "polars": pl.DataFrame(data), "arrow": pa.table({k: list(v) for k, v in data.items()})}
globals().update(bare)
for name, frame in bare.items():
    globals()["nw_" + name] = nw.from_native(frame)
    globals()["nw_n_" + name] = nw.from_native(frame)["n"]
nw1_pandas = nw1.from_native(pandas)
del name, frame, bare, data
''')
        listed = {each["name"]: each for each in json.loads(rt.variables())}
        self.assertEqual(len(listed), 10)
        for name, variable in listed.items():
            with self.subTest(name):
                self.assertEqual(variable.get("opens"), "table")
                table = self.table(name, start=100)
                series = "_n_" in name
                self.assertEqual((table["start"], table["count"], table["rows"]), (100, 50, 150))
                self.assertEqual((table["type"], table["size"]), (variable["type"], variable["value"]))
                self.assertEqual(table["width"], 1 if series else 2)
                self.assertEqual(table["types"][0].lower(), "int64")
                self.assertEqual(len(self.rows(table)), 51)
                cells = re.findall(r"<td>(.*?)</td>", table["html"])
                self.assertEqual(cells[0], "100")
                if not series:
                    self.assertIn("&lt;b&gt;", cells[1])

    @unittest.skipUnless(HAS_OTHER_TABLES, "polars, narwhals and pyarrow are not installed")
    def test_tables_of_other_libraries_sort_too(self):
        self.define('''
import narwhals as nw, polars as pl, pyarrow as pa
data = {"n": [2.0, None, float("nan"), 1.0, 2.0], "t": ["b", "a", "c", "d", "e"], "l": [[2], [1], [3], [0], [4]]}
p, a = pl.DataFrame(data), pa.table(data)
w, s, chunks = nw.from_native(p), p["n"], pa.concat_tables([a, a])
''')
        # polars puts text in quotation marks.
        cells = lambda name, at=0, **sort: re.findall(r"<td>(?:&quot;)?(.*?)(?:&quot;)?</td>", self.table(name, **sort)["html"])[at::1 if name == "s" else 3]
        for name in "pwa":
            with self.subTest(name):
                self.assertEqual("".join(cells(name, 1, by=0))[:3], "dbe")
                self.assertEqual("".join(cells(name, 1, by=0, down=True))[:3], "bed")
                self.assertEqual("".join(cells(name, 1, by=1, down=True)), "edcba")
                self.assertEqual("".join(cells(name, 1, by=2)), "dabce")
        self.assertEqual(cells("s", by=0)[:3], ["1.0", "2.0", "2.0"])
        self.assertEqual("".join(cells("chunks", 1, by=1)), "aabbccddee")

    def code(self, name, rows=(), columns=(), **sort):
        """The code for a selection, put together as the page does it."""
        table = self.table(name, **sort)
        how = table["how"]
        if not rows and not columns:
            return how["order"]
        places = [how["places"][row] for row in rows]
        in_a_row = len(rows) > 1 and places == list(range(places[0], places[0] + len(rows)))
        kind = lambda many: "none" if not many else "one" if len(many) == 1 else "some"
        columns = columns if how["columns"] else ()
        return how["forms"][f"{'range' if in_a_row else kind(rows)} {kind(columns)}"].format(
            table=table["code"] if rows else how["order"] or table["code"],
            rows=f"{how['rows'][rows[0]]}:{how['ends'][rows[-1]]}" if in_a_row else ", ".join(how["rows"][row] for row in rows),
            columns=", ".join(how["columns"][column] for column in columns),
        )

    def test_code_for_a_selection(self):
        self.define("df = pd.DataFrame({'a': [3, 1, 2, 4], 'b c': list('wxyz'), 'd': [1.5, None, 0, 2]}, index=[5, 7, 8, 9])")
        self.assertEqual(self.code("df"), "")
        self.assertEqual(self.code("df", columns=[1]), 'df["b c"]')
        self.assertEqual(self.code("df", columns=[0, 2]), 'df[["a", "d"]]')
        self.assertEqual(self.code("df", rows=[1]), "df.loc[7]")
        self.assertEqual(self.code("df", rows=[0, 2]), "df.loc[[5, 8]]")
        self.assertEqual(self.code("df", rows=[1, 2, 3]), "df.loc[7:9]")
        self.assertEqual(self.code("df", rows=[1], columns=[0]), 'df.loc[7, "a"]')
        self.assertEqual(self.code("df", rows=[0, 2], columns=[0, 2]), 'df.loc[[5, 8], ["a", "d"]]')
        self.assertEqual(self.code("df", by=0, down=True), 'df.sort_values("a", ascending=False)')
        self.assertEqual(self.code("df", columns=[1], by=0), 'df.sort_values("a")["b c"]')
        self.assertEqual(self.code("df", rows=[0, 3], by=0), "df.loc[[7, 9]]", "rows have their labels in any order")

    def test_code_goes_by_position_where_labels_do_not_do(self):
        self.define("""
twice = pd.DataFrame({'a': [1, 2, 3]}, index=['x', 'x', 'y'])
same = pd.DataFrame([[1, 2], [3, 4]], columns=['a', 'a'])
days = pd.Series([1, 2], index=pd.to_datetime(['2026-01-01', '2026-01-02']))
""")
        self.assertEqual(self.code("twice", rows=[0, 2], columns=[0]), 'twice["a"].iloc[[0, 2]]')
        self.assertEqual(self.code("twice", rows=[0, 1]), "twice.iloc[0:2]")
        self.assertEqual(self.code("same", columns=[1]), "same.iloc[:, 1]")
        self.assertEqual(self.code("same", rows=[0], columns=[1]), "same.iloc[0, 1]")
        self.assertEqual(self.code("same", by=1), "", "it has no name to sort by")
        self.assertEqual(self.code("days", rows=[1], columns=[0]), "days.iloc[1]")
        self.assertEqual(self.code("days", by=0, down=True), "days.sort_values(ascending=False)")

    def test_code_sorts_as_the_page_does(self):
        self.define("df = pd.DataFrame({'n': [i % 3 for i in range(200)], 'mixed': [1, 'a'] * 100})")
        order = self.table("df", by=0)["how"]["places"]
        code = self.code("df", by=0)
        self.assertEqual(list(eval(code, rt.GLOBALS).index[:100]), order)
        self.assertEqual(code, 'df.sort_values("n", kind="stable")', "says how, as equal ones would end up elsewhere")
        self.assertEqual(self.code("df", by=1), "", "pandas can't sort these")

    @unittest.skipUnless(HAS_OTHER_TABLES, "polars, narwhals and pyarrow are not installed")
    def test_code_for_tables_of_other_libraries(self):
        self.define('''
import narwhals as nw, numpy as np, polars as pl, pyarrow as pa
data = {"a": [3, None, 2, 4], "b": list("wxyz")}
p, t, m = pl.DataFrame(data), pa.table(data), np.arange(12).reshape(4, 3)
w, s, v = nw.from_native(p), p["a"], m[:, 0]
''')
        for name in "pw":
            self.assertEqual(self.code(name, columns=[0, 1]), f'{name}[["a", "b"]]')
            self.assertEqual(self.code(name, rows=[2]), f"{name}[2]")
            self.assertEqual(self.code(name, rows=[0, 2], columns=[1]), f'{name}[[0, 2], "b"]')
            self.assertEqual(self.code(name, rows=[1, 2], columns=[0, 1]), f'{name}[1:3, ["a", "b"]]')
            self.assertEqual(self.code(name, by=1, down=True), f'{name}.sort("b", descending=True)')
            self.assertEqual(self.code(name, by=0), f'{name}.sort("a", nulls_last=True)')
        self.assertEqual(self.code("s", rows=[0, 2]), "s[[0, 2]]")
        self.assertEqual(self.code("s", by=0), "s.sort(nulls_last=True)")
        self.assertEqual(self.code("t", columns=[0]), 't["a"]')
        self.assertEqual(self.code("t", columns=[0, 1]), 't.select(["a", "b"])')
        self.assertEqual(self.code("t", rows=[0, 2], columns=[0, 1]), 't.select(["a", "b"]).take([0, 2])')
        self.assertEqual(self.code("t", rows=[1, 2]), "t[1:3]")
        self.assertEqual(self.code("t", by=0, down=True), 't.sort_by([("a", "descending")])')
        self.assertEqual(self.code("m", columns=[1]), "m[:, 1]")
        self.assertEqual(self.code("m", rows=[0, 2], columns=[0, 2]), "m[[0, 2]][:, [0, 2]]", "numpy would pair them up")
        self.assertEqual(self.code("m", by=1, down=True), "m[(-m[:, 1]).argsort()]")
        self.assertEqual(self.code("v", rows=[3]), "v[3]")
        self.assertEqual(self.code("v", by=0), "v[v.argsort()]")

    def test_tables_copy_as_spreadsheets_take_them(self):
        self.define("""
df = pd.DataFrame({'a': [3, None, 2], 't': ['x\\ty', 'z', None]})
named, s = df.set_index('t'), df['a']
""")
        copy = rt.copy_table
        self.assertEqual(copy("df"), "a\tt\n3.0\tx y\n\tz\n2.0\t")
        self.assertEqual(copy("df", by=0), "a\tt\n2.0\t\n3.0\tx y\n\tz")
        self.assertEqual(copy("df", columns=[1]), "t\nx y\nz\n")
        self.assertEqual(copy("df", rows=[2, 0], columns=[0]), "2.0\n3.0")
        self.assertEqual(copy("named"), "t\ta\nx y\t3.0\nz\t\n\t2.0", "labels that say something")
        self.assertEqual(copy("named", columns=[0]), "a\n3.0\n\n2.0")
        self.assertEqual(copy("s"), "3.0\n\n2.0")
        self.assertEqual(copy("nope"), "")
        self.define("df = pd.DataFrame({'a': [7]})", "ex01")
        self.assertEqual(copy("df", envir="ex01"), "a\n7")

    @unittest.skipUnless(HAS_OTHER_TABLES, "polars, narwhals and pyarrow are not installed")
    def test_a_series_in_narwhals_has_no_columns(self):
        self.define('import narwhals as nw, polars as pl; s = nw.from_native(pl.Series("x", [3, 1, None, 2]), series_only=True)')
        part = json.loads(rt.look_into("s", by=0))
        self.assertEqual(part["how"]["columns"], [])
        self.assertEqual(part["how"]["order"], "s.sort(nulls_last=True)")
        self.assertEqual(part["how"]["forms"]["some none"], "{table}[[{rows}]]")
        self.assertEqual(rt.copy_table("s", rows=[3, 0]), "2\n3")
        self.assertEqual(rt.copy_table("s"), "3\n1\n\n2")

    def test_tables_of_other_libraries_copy_too(self):
        self.define('''
import narwhals as nw, numpy as np, polars as pl, pyarrow as pa
data = {"a": [3, None, 2], "b": ["x", "y", None]}
p, t, m = pl.DataFrame(data), pa.table(data), np.arange(6).reshape(2, 3)
w, v = nw.from_native(p), m[0]
''')
        for name in "ptw":
            with self.subTest(name):
                self.assertEqual(rt.copy_table(name, by=0), "a\tb\n2\t\n3\tx\n\ty")
                self.assertEqual(rt.copy_table(name, rows=[1, 0], columns=[1, 0]), "y\t\nx\t3")
        self.assertEqual(rt.copy_table("m", columns=[0, 2]), "0\t2\n0\t2\n3\t5")
        self.assertEqual(rt.copy_table("v"), "0\n1\n2")

    @unittest.skipUnless(HAS_OTHER_TABLES, "polars, narwhals and pyarrow are not installed")
    def test_tables_without_html_of_their_own_show_as_tables(self):
        import narwhals as nw, pandas as pd, polars as pl, pyarrow as pa

        frame = pd.DataFrame({"n": [1, 2], "t": ["<b>", None]})
        self.assertEqual(rt.mime_bundle(nw.from_native(frame))[0]["text/html"], frame._repr_html_())
        self.assertIn("<td>i64</td>", rt.mime_bundle(nw.from_native(pl.DataFrame({"n": [1]})))[0]["text/html"])

        table = pa.table({"n": [1, None], "t": ["<b>", "c"]})
        data, metadata = rt.mime_bundle(table)
        self.assertEqual(re.findall(r"<td>(.*?)</td>", data["text/html"]), ["1", "&lt;b&gt;", "None", "c"])
        self.assertEqual(data["text/plain"], repr(table))
        self.assertEqual(metadata["text/html"], {"types": ["int64", "string"]})
        long = rt.mime_bundle(pa.table({"n": range(61)}))[0]["text/html"]
        self.assertEqual(len(re.findall("<td>", long)), 10)
        self.assertTrue(long.endswith("<p>61 rows × 1 columns</p>"))

    @unittest.skipUnless(HAS_PANDAS, "pandas is not installed")
    def test_data_frames_come_with_the_types_of_their_columns(self):
        import pandas as pd

        types = lambda obj: rt.mime_bundle(obj)[1].get("text/html")
        self.assertEqual(types(pd.DataFrame({"n": [1], "x": [0.5]})), {"types": ["int64", "float64"]})
        self.assertIsNone(types(pd.DataFrame([[1]], columns=pd.MultiIndex.from_tuples([("a", "b")]))))
        self.assertIsNone(types(pd.Series([1])))

    @unittest.skipUnless(HAS_OTHER_TABLES, "polars, narwhals and pyarrow are not installed")
    def test_arrow_tables_open_when_pandas_was_there_first(self):
        # pandas looks for pyarrow once, when it is imported.
        code = """
import sys
sys.path.insert(0, sys.argv[1])
sys.modules["pyarrow"] = None
import pandas
del sys.modules["pyarrow"]
import pyarrow, qpyodide_runtime as rt
rt.GLOBALS["t"] = pyarrow.table([[1, None], ["x", "y"]], names=["a", "a"])
print(rt.look_into("t"))
"""
        result = subprocess.run(
            [sys.executable, "-B", "-c", code, os.path.dirname(rt.__file__)], capture_output=True, text=True, check=True
        )
        table = json.loads(result.stdout)
        self.assertEqual(self.rows(table), [["a", "a"], ["1", "x"], ["None", "y"]])

    @unittest.skipUnless(HAS_OTHER_TABLES, "polars, narwhals and pyarrow are not installed")
    def test_lazy_frames_have_no_rows_to_show_yet(self):
        self.define("import narwhals as nw, polars as pl\nlazy = pl.LazyFrame({'a': [1]})\nwrapped = nw.from_native(lazy)")
        self.assertEqual([(each["type"], each["value"], "table" in each) for each in json.loads(rt.variables())], [
            ("LazyFrame", "not collected yet", False),
        ] * 2)

    def test_one_that_python_cannot_show(self):
        self.define("class Odd:\n    def __repr__(self): raise ValueError('no')\ndf = pd.DataFrame({'a': [Odd()]})")
        self.assertEqual(self.table("df"), {"error": "ValueError: no"})


class EnvironmentTests(unittest.TestCase):
    """Cells with an `envir` option."""

    def setUp(self):
        before = dict(rt.GLOBALS)
        rt.GLOBALS.clear()
        rt.GLOBALS["__name__"] = "__main__"
        self.addCleanup(lambda: (rt.GLOBALS.clear(), rt.GLOBALS.update(before), rt.ENVIRONMENTS.clear()))

    def run_in(self, envir, code):
        exec(code, rt.namespace(envir))

    def test_reads_the_shared_variables_but_keeps_its_own(self):
        self.run_in(None, "x = 1\ndef double(n): return n * 2")
        self.run_in("a", "x += 1\ny = double(x)\ndef own(): return x, y\nz = own()")
        self.assertEqual(rt.namespace("a")["z"], (2, 4))
        self.assertEqual(rt.GLOBALS["x"], 1)
        self.assertNotIn("y", rt.GLOBALS)

    def test_sees_shared_variables_that_come_later(self):
        self.run_in("a", "def total(): return later")
        self.run_in(None, "later = 3")
        self.run_in("a", "t = total()")
        self.assertEqual(rt.namespace("a")["t"], 3)

    def test_cells_with_the_same_name_share_one(self):
        self.run_in("a", "x = 1")
        self.run_in("b", "x = 2")
        self.run_in("a", "y = x")
        self.assertEqual(rt.namespace("a")["y"], 1)

    def test_a_name_nobody_defined_is_still_an_error(self):
        with self.assertRaisesRegex(NameError, "name 'nope' is not defined"):
            self.run_in("a", "nope")

    def test_global_means_the_shared_one(self):
        for name in (None, "", "global"):
            self.assertIs(rt.namespace(name), rt.GLOBALS)

    def test_variables_name_their_environment(self):
        self.run_in("b", "x = 1\ndef f(): pass")
        self.run_in("a", "x = 2")
        self.run_in(None, "x = 3")
        self.run_in("empty", "")
        listed = [(v.get("envir"), v["name"], v["value"]) for v in json.loads(rt.variables())]
        self.assertEqual(listed, [(None, "x", "3"), ("b", "f", "()"), ("b", "x", "1"), ("a", "x", "2")])


class CheckTests(StandInPyodide, unittest.TestCase):
    """Comparing the answer to an exercise with its solution."""

    def setUp(self):
        super().setUp()
        before = dict(rt.GLOBALS)
        rt.GLOBALS.clear()
        rt.GLOBALS["__name__"] = "__main__"
        self.addCleanup(lambda: (
            rt.GLOBALS.clear(), rt.GLOBALS.update(before), rt.ENVIRONMENTS.clear(), exercises._REPLACED.clear(),
            exercises._PREPARED.clear(), exercises._BEGUN.clear(),
        ))
        self.events = []
        self.ran = []

        async def eval_code_async(source, globals, filename, **kwargs):
            self.ran.append(filename)
            tree = ast.parse(source, filename)
            last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
            exec(compile(tree, filename, "exec"), globals)
            if last is None:
                return None
            value = eval(compile(ast.Expression(last.value), filename, "eval"), globals)
            return None if source.rstrip().endswith(";") else value

        self.stand_in(eval_code_async)
        rt.set_emit(lambda event: self.events.append(json.loads(event)))

    def run_code(self, code, label="ex01", envir="ex01", **options):
        self.events.clear()
        with contextlib.redirect_stdout(io.StringIO()) as out:
            error = asyncio.run(rt.run(code, label, envir=envir, **options))
        self.printed = out.getvalue()
        return json.loads(error) if error else None

    def check(self, code, solution, **options):
        """The verdict: whether the answer is correct, and what to tell the reader."""
        self.error = self.run_code(code, exercise=True, solution=solution, **options)
        verdicts = [event for event in self.events if event["type"] == "verdict"]
        self.detail = verdicts[0].get("detail") if verdicts else None
        self.mistake = verdicts[0].get("mistake") if verdicts else None
        return (verdicts[0]["correct"], verdicts[0]["message"]) if verdicts else None

    def assert_correct(self, code, solution, **options):
        self.assertEqual(self.check(code, solution, **options), (True, ""))

    def assert_wrong(self, code, solution, message):
        self.assertEqual(self.check(code, solution), (False, message))

    def assert_unknown(self, code, solution):
        self.assertEqual(self.check(code, solution), (None, exercises.UNCHECKED_MESSAGE))

    def test_only_a_check_has_a_verdict(self):
        self.run_code("1", exercise=True)
        self.assertEqual([event["type"] for event in self.events], ["display"])

    def test_compares_the_last_value(self):
        self.assert_correct("total = 0\nfor n in [1, 2]: total += n\ntotal", "sum([1, 2])")
        self.assertEqual([event["type"] for event in self.events], ["display", "verdict"])
        self.assert_wrong("2", "3", "Your answer doesn't match the solution.")

    def test_numbers_may_differ_by_rounding_and_by_type(self):
        self.assert_correct("0.1 + 0.2", "0.3")
        self.assert_correct("3.0", "3")
        self.assert_correct("float('nan')", "float('nan') + 0")
        self.assert_correct("10 ** 400 + 0", "10 ** 400")
        self.assert_wrong("float('inf')", "1", "Your answer doesn't match the solution.")
        self.assert_wrong("10 ** 400", "1.5", "Your answer doesn't match the solution.")
        self.assert_wrong("0.33", "1 / 3", "Your answer doesn't match the solution.")
        self.assert_wrong("10 ** 400 + 1", "10 ** 400", "Your answer doesn't match the solution.")
        self.assert_wrong("1", "1 == 1", "Your answer is of type `int`, but it should be `bool`.")

    def test_values_inside_others_compare_the_same_way(self):
        self.assert_correct("[(0.1 + 0.2, 'a')]", "[(0.3, 'a')]")
        self.assert_correct("{'b': [2.0], 'a': None}", "{'a': None, 'b': [2]}")
        self.assert_correct("{1, 2}", "{2, 1}")
        self.assert_wrong("{'a': 1}", "{'b': 1}", "Your answer doesn't match the solution.")

    def test_says_how_an_answer_differs(self):
        self.assert_wrong("'3'", "3", "Your answer is of type `str`, but it should be `int`.")
        self.assert_wrong("(1, 2)", "[1, 2]", "Your answer is of type `tuple`, but it should be `list`.")
        self.assert_wrong("[1]", "[1, 2]", "Your answer has 1 item, but it should have 2.")
        self.assert_wrong("'hello  World'", "'Hello world'", "Almost. Check the spaces and capital letters.")

    def test_a_missing_last_value(self):
        self.assert_wrong("total = 3", "3", "Your code doesn't show an answer. Put it on the last line.")
        self.assert_wrong("", "3", "Your code doesn't show an answer. Put it on the last line.")
        self.assert_wrong("def f(): 3\nf()", "3",
                          "The last line gives `None`. If it calls a function, make sure that the function returns something.")
        self.assert_correct("print(3)", "3")
        self.assert_correct("print('a')", "'a'")
        self.assert_wrong("print(4)", "3", "What your code prints doesn't match the solution.")

    def test_compares_what_was_printed(self):
        solution = "for n in range(3): print(n)"
        self.assert_correct("print('0\\n1 \\n2')", solution)
        self.assertEqual(self.printed, "0\n1 \n2\n")
        self.assert_correct("6", "print(6)")
        self.assert_wrong("x = 1", solution, "Your code doesn't print anything.")
        self.assert_wrong("print(1)", solution, "What your code prints doesn't match the solution.")
        self.assert_wrong("print('total: 6')", "print('Total: 6')", "Almost. Check the spaces and capital letters.")
        self.assert_wrong("print('* ')", "print(' *')", "Almost. Check the spaces and capital letters.")

    def test_compares_the_variable_that_was_assigned_last(self):
        self.assert_correct("total = 3", "start = 1\ntotal = start + 2")
        self.assert_wrong("x = 3", "total = 3", "Your code doesn't define `total`.")
        self.assert_wrong("total = 4", "total = 3", "`total` doesn't match the solution.")
        self.assert_wrong("a, b = 1, 3", "a, b = 1, 2", "`b` doesn't match the solution.")
        self.assert_wrong("d = {}", "d = {}\nd['a'] = 1", "`d` has 0 items, but it should have 1.")
        self.assert_correct("total = sum([1, 2])", "total = 0\nfor n in [1, 2]:\n    total += n")
        self.assert_correct("squares = [n * n for n in range(3)]",
                            "squares = []\nfor n in range(3):\n    square = n * n\n    squares.append(square)")

    def test_what_cannot_be_compared_is_no_mistake(self):
        self.assert_unknown("def f(): return 1", "def f(): return 1 + 0")
        self.assert_unknown("x = [object()]\nx", "[object()]")
        self.assert_unknown("x = 1", "[object()]")
        self.assert_unknown("import time", "import time\ntime.sleep(0)")

    def test_the_same_code_is_always_correct(self):
        self.assert_correct("def f():  # mine\n  return 1", "def f():\n    return 1")
        self.assert_correct("object( )", "object()")

    def test_objects_of_the_readers_own_class(self):
        define = "class Dog:\n    def __init__(self, name): self.name = name\n"
        self.assert_correct(define + "Dog('Rex')", define + "Dog('Re' + 'x')")
        self.assert_wrong(define + "Dog('Max')", define + "Dog('Rex')", "Your answer doesn't match the solution.")

    def test_an_error_has_no_verdict(self):
        self.assertIsNone(self.check("1 / 0", "1"))
        self.assertEqual(self.error["name"], "ZeroDivisionError")

    def test_a_broken_solution_is_no_mistake_of_the_reader(self):
        self.assert_unknown("1", "1 / 0")
        self.assertIn("ZeroDivisionError", self.detail)
        self.assertIsNone(self.error)
        self.assert_unknown("1", "1 +")
        self.assertIn("SyntaxError", self.detail)

    def test_the_solution_stays_out_of_sight(self):
        solution = "import sys\nprint('secret')\nprint('secret', file=sys.stderr)\ndisplay('secret')\ntotal = 1\ntotal"
        builtins.display = rt.display
        self.addCleanup(lambda: delattr(builtins, "display"))
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.assert_correct("1", solution)
        self.assertNotIn("secret", self.printed + err.getvalue() + json.dumps(self.events))
        self.assertNotIn("total", rt.namespace("ex01"))

    def test_both_start_from_the_same_variables(self):
        self.run_code("prices = [3, 5]", label="setup", envir=None)
        for _ in range(2):
            self.assert_correct("prices.append(8)\nprices", "prices.append(8)\nprices")
            self.assert_correct("prices.append(8); prices", "prices += [8]\nprices")
        self.assertEqual(rt.GLOBALS["prices"], [3, 5], "both change copies")

    def test_what_earlier_tries_left_behind_does_not_count(self):
        self.run_code("start = 10", label="setup")
        self.run_code("sum = 0\nstart = 5\nextra = 1", exercise=True)
        self.assert_correct("start + sum([1, 2])", "sum([start, 1, 2])")
        self.assertIsNone(self.check("extra", "1"))
        self.assertEqual(self.error["name"], "NameError")

    def test_what_other_cells_changed_since_stays(self):
        for envir in ("ex01", None):
            self.run_code("x = 1", exercise=True, envir=envir)
            self.run_code("x = 2", label="other", envir=envir)
            self.assert_correct("x", "2", envir=envir)

    def attempt(self, code, **options):
        """Run an exercise without a check. Return the text of what it shows, or its error."""
        error = self.run_code(code, exercise=True, **options)
        return error["message"] if error else [event["data"]["text/plain"] for event in self.events]

    def test_a_part_of_the_code_goes_on_where_the_last_run_ended(self):
        setup = self.setup("prices = [3]\ndef total():\n    return sum(prices)")
        rt.GLOBALS["shared"] = [1]
        for options in ({}, setup):
            self.attempt("total = 0", **options)
            self.assertEqual(self.attempt("shared.append(2)\nx = 1", part=True, **options), [])
            self.assertEqual(self.attempt("x += 1\nx, shared", part=True, **options), ["(2, [1, 2])"])
            self.assertEqual(self.attempt("x", **options), "name 'x' is not defined")
        self.assertEqual(rt.GLOBALS["shared"], [1])

    def test_a_part_of_the_code_starts_from_the_setup_once(self):
        setup = self.setup("prices = [3]\ndef total():\n    return sum(prices)")
        self.assertEqual(self.attempt("prices.append(5)\ntotal()", part=True, **setup), ["8"])
        self.assertEqual(self.attempt("prices.append(5)\ntotal()", part=True, **setup), ["13"])
        self.assertEqual(self.attempt("prices.append(5)\ntotal()", **setup), ["8"])

    def test_an_exercise_cannot_change_what_it_shares(self):
        rt.GLOBALS["prices"] = [3]
        for _ in range(2):
            self.assertEqual(self.attempt("prices.append(13)\nprices"), ["[3, 13]"])
        self.assertEqual(rt.GLOBALS["prices"], [3])
        rt.GLOBALS["prices"].append(5)
        self.assertEqual(self.attempt("prices"), ["[3, 5]"])
        self.assert_correct("prices.append(1)", "prices += [1]")
        self.assert_correct("prices.append(1)", "prices += [1]")

    def test_every_run_starts_over(self):
        self.run_code("prices = [3]")
        self.attempt("total = 1\nprices.append(13)")
        self.assertIn("total", self.attempt("total"))
        self.attempt("del prices")
        self.assertEqual(self.attempt("prices"), ["[3]"])
        self.attempt("prices.append(13)\noops")
        self.assertEqual(self.attempt("prices"), ["[3]"])

    def test_only_what_an_exercise_changed_is_its_own(self):
        rt.GLOBALS.update(prices=[3], names=["a"])
        self.attempt("total = sum(prices) + len(names)\nnames.clear()")
        own = {name for name in rt.ENVIRONMENTS["ex01"] if not name.startswith("__")}
        self.assertEqual(own, {"total", "names"})

    def test_exercises_in_one_environment_build_on_each_other(self):
        rt.GLOBALS["prices"] = [3]
        self.attempt("prices.append(13)", label="first", envir="shop")
        for _ in range(2):
            self.assertEqual(self.attempt("prices.pop()\nprices", label="second", envir="shop"), ["[3]"])
        self.assertEqual(rt.GLOBALS["prices"], [3])

    def test_an_exercise_in_the_shared_environment_changes_it(self):
        rt.GLOBALS["prices"] = [3]
        self.attempt("prices.append(13)\ntotal = 1", envir="global")
        self.assertEqual(self.attempt("total", envir="global"), ["1"])
        self.assertEqual(rt.GLOBALS["prices"], [3, 13])
        self.attempt("del total", envir="global")
        self.assert_correct("1 + 1", "2", envir="global")

    def test_what_cannot_be_copied_is_shared(self):
        rt.GLOBALS.update(json=json, lines=iter("ab"), make=lambda: 1)
        self.assertEqual(self.attempt("json.dumps(next(lines)), make()"), ["('\"a\"', 1)"])

    def examine(self, code, checks, **options):
        """The verdict of the author's own check."""
        return self.check(code, None, checks=checks, **options)

    def setup(self, code):
        return {"setup": [["ex01-setup", code]]}

    def test_every_run_starts_from_the_setup_which_stays_out_of_sight(self):
        setup = self.setup("print('hidden')\nprices = [3]\nprices")
        for _ in range(2):
            self.assertEqual(self.attempt("prices.append(13)\nprices", **setup), ["[3, 13]"])
            self.assertEqual(self.printed, "")
        self.assertNotIn("prices", rt.GLOBALS)

    def test_the_solution_the_mistakes_and_the_check_start_from_the_setup_too(self):
        setup = self.setup("prices = [3, 5]")
        self.assert_correct("prices.append(8)\nsum(prices)", "prices.append(8)\nsum(prices)", **setup)
        self.check("len(prices)", "sum(prices)", mistakes=["len(prices)"], **setup)
        self.assertEqual(self.mistake, 0)
        self.assertEqual(self.examine("sum(prices)", "assert result == sum(prices)", **setup), (True, ""))

    def test_a_setup_runs_once_as_long_as_it_would_do_the_same(self):
        setup = self.setup("import json\nprices = [3]")
        rt.GLOBALS["json"] = json
        for _ in range(2):
            self.attempt("prices", **setup)
        self.assertEqual(self.ran.count("<ex01-setup>"), 1)
        self.assertEqual(self.attempt("prices", **self.setup("prices = [5]")), ["[5]"], "another cell of that name")

    def test_a_setup_keeps_up_with_the_variables_of_other_cells(self):
        rt.GLOBALS["prices"] = [3]
        setup = self.setup("prices.append(5)\ntop = max(prices)")
        self.assertEqual(self.attempt("prices, top", **setup), ["([3, 5], 5)"])
        rt.GLOBALS["prices"].append(8)
        self.assertEqual(self.attempt("prices, top", **setup), ["([3, 8, 5], 8)"])
        self.assertEqual(rt.GLOBALS["prices"], [3, 8])

    def test_what_a_setup_only_reads_is_not_the_exercises_own(self):
        rt.GLOBALS.update(prices=[3], json=json)
        self.attempt("top", **self.setup("json.dumps(prices)\ntop = max(prices)"))
        own = {name for name in rt.ENVIRONMENTS["ex01"] if not name.startswith("__")}
        self.assertEqual(own, {"top"})

    def test_what_cannot_be_copied_is_made_again(self):
        setup = self.setup("lines = (line for line in 'ab')")
        for _ in range(2):
            self.assertEqual(self.attempt("next(lines)", **setup), ["'a'"])

    def test_random_numbers_from_the_setup_are_the_same_for_all(self):
        setup = self.setup("import random\nrng = random.Random(1)")
        self.assert_correct("rng.random()", "rng.random()", **setup)

    def test_functions_of_the_setup_use_the_variables_of_the_code_that_calls_them(self):
        setup = self.setup("rate = 2\nprices = [3]\ndef tax(x: int = 5) -> int:\n    'Tax.'\n    return x * rate\n"
                           "def add(x):\n    prices.append(x)\ndef twice(x):\n    return double(double(x))")
        self.assertEqual(self.attempt("rate = 4\ntax(), tax.__doc__, tax.__annotations__['x']", **setup),
                         ["(20, 'Tax.', <class 'int'>)"])
        for _ in range(2):
            self.assertEqual(self.attempt("add(1)\nprices", **setup), ["[3, 1]"])
        self.assert_correct("tax()", "rate = 1\ntax() * 2", **setup)
        double = "def double(x):\n    return x * {}\ntwice(1)"
        self.assertEqual(self.check(double.format(3), double.format(2), **setup)[0], False)
        self.assert_correct(double.format(2), double.format("2.0"), **setup)

    def test_an_error_in_the_setup_says_that_the_readers_code_has_not_run(self):
        setup = self.setup("total = sum(prices)")
        error = self.run_code("total", exercise=True, **setup)
        self.assertEqual(error["name"], "NameError")
        self.assertNotIn("<ex01>", self.ran)
        lines = error["traceback"].splitlines()
        self.assertIn('File "<ex01-setup>", line 1', lines[1])
        self.assertEqual(lines[-1], exercises.SETUP_NOTE)
        rt.GLOBALS["prices"] = [3, 5]
        self.assertEqual(self.attempt("total", **setup), ["8"])
        self.assertIn("SyntaxError", self.run_code("1", exercise=True, **self.setup("a b"))["traceback"])

    def test_a_setup_cannot_ask(self):
        rt.GLOBALS["ask"] = rt._input
        error = self.run_code("name", exercise=True, allow_input=True, **self.setup("name = ask('Name? ')"))
        self.assertEqual(error["message"], rt.INPUT_CELL_MESSAGE)

    def test_a_setup_in_the_shared_environment_changes_it(self):
        setup = self.setup("prices = [3]")
        for _ in range(2):
            self.assertEqual(self.attempt("prices.append(13)\nprices", envir="global", **setup), ["[3, 13]"])
        self.assertEqual(rt.GLOBALS["prices"], [3, 13])

    def test_a_clean_environment_knows_only_its_own_variables(self):
        rt.GLOBALS.update(prices=[3], tax=lambda: 1)
        for code in ("prices", "tax()", "def f():\n    return prices\nf()"):
            self.assertEqual(self.run_code(code, inherit=False)["name"], "NameError")
        self.assertIsNone(self.run_code("prices = [5]\nlen(prices)", inherit=False))
        self.assertIsNone(self.run_code("prices[0]", inherit=False))
        self.assertIsNone(self.run_code("tax()"), "another cell with the same environment")

    def test_a_clean_exercise_starts_from_its_setup_alone(self):
        rt.GLOBALS.update(prices=[3], total=3)
        clean = {**self.setup("prices = [5]"), "inherit": False}
        self.assertEqual(self.attempt("prices", **clean), ["[5]"])
        self.assertIn("total", self.attempt("total", **clean))
        self.assert_correct("sum(prices)", "sum(prices)", **clean)
        self.assertEqual(self.examine("1", "assert total == 3", **clean), (False, "Your code doesn't define `total`."))
        clean = {**self.setup("total + 1"), "inherit": False}
        self.assertEqual(self.run_code("1", exercise=True, **clean)["name"], "NameError")

    def test_one_row_is_a_row(self):
        table = types.SimpleNamespace(shape=(1, 2), columns=["a", "b"])
        self.assertEqual(rt._size(table), "1 row × 2 columns")
        table.shape = (2, 1)
        self.assertEqual(rt._size(table), "2 rows × 1 column")

    def test_knows_the_common_mistakes(self):
        rt.GLOBALS["prices"] = [3, 5, 8]
        mistakes = ["len(prices)", "prices.pop()\nsum(prices)"]
        self.assertEqual(self.check("4 - 1", "sum(prices)", mistakes=mistakes)[0], False)
        self.assertEqual(self.mistake, 0)
        self.check("n = 0\nn + 8", "sum(prices)", mistakes=mistakes)
        self.assertEqual(self.mistake, 1)
        self.assert_correct("16", "sum(prices)", mistakes=mistakes)
        self.assertIsNone(self.mistake)
        self.assertEqual(rt.GLOBALS["prices"], [3, 5, 8])

    def test_other_wrong_answers_are_described_as_ever(self):
        wrong = False, "Your answer doesn't match the solution."
        self.assertEqual(self.check("1", "3", mistakes=["2"]), wrong)
        self.assertIsNone(self.mistake)

    def test_a_mistake_can_be_what_was_printed_or_assigned(self):
        self.check("print('hello')", "print('Hello!')", mistakes=["print('hello')\n", "print('Hello')"])
        self.assertEqual(self.mistake, 0)
        self.check("total = 5 - 3", "total = 3", mistakes=["total = 1", "total = 2"])
        self.assertEqual(self.mistake, 1)

    def test_a_mistake_that_fails_tells_the_author_and_the_others_still_count(self):
        self.check("2", "3", mistakes=["1 / 0", "import math\nlambda: 1", "2 + 0"])
        self.assertEqual(self.mistake, 2)
        self.assertEqual(self.check("1", "3", mistakes=["1 / 0"])[0], False)
        self.assertIn('File "<ex01-mistake-1>", line 1', self.detail)

    def test_the_authors_check_tries_the_readers_function(self):
        checks = "assert double(2) == 4, 'Try `double(2)`.'\nassert double('a') == 'aa'"
        self.assertEqual(self.examine("def double(x): return x * 2", checks), (True, ""))
        self.assertEqual(self.examine("def double(x): return x + 1", checks), (False, "Try `double(2)`."))
        self.assertEqual(self.examine("def double(x): return 4", checks), (False, ""))
        self.assertEqual(self.examine("def twice(x): return 4", checks), (False, "Your code doesn't define `double`."))
        self.assertEqual(
            self.examine("def double(x): return x / 0", checks),
            (False, "Your code stops with an error when it is checked: `ZeroDivisionError: division by zero`."),
        )
        self.assertIsNone(self.detail)

    def test_the_authors_check_knows_what_the_code_did(self):
        self.assertEqual(self.examine("print('a')\n1 + 1", "result == 2 and output == 'a\\n'"), (True, ""))
        self.assertEqual(self.examine("1 + 1", "'+' not in user_code"), (False, ""))
        self.assertEqual(self.examine("result = 3\nresult * 2", "result"), (True, ""))
        self.assertEqual(self.examine("result = 3\nresult * 2", "assert result == 6"), (True, ""))
        self.assertEqual(self.examine("result = 3", "assert result == 3"), (True, ""))

    def test_the_authors_check_may_give_its_own_verdict(self):
        verdict = "{'correct': result == 2, 'message': 'Two it is.'}"
        self.assertEqual(self.examine("1 + 1", verdict), (True, "Two it is."))
        self.assertEqual(self.examine("1", verdict), (False, "Two it is."))
        self.assertEqual(self.examine("1", "{'correct': False}"), (False, ""))

    def test_a_check_that_fails_tells_the_author(self):
        correct, message = self.examine("def one(): return 1", "one(1)")
        self.assertIsNone(correct)
        self.assertRegex(message, r"^The check stopped with an error: `TypeError: .*one\(\) takes 0")
        self.assertIn("<ex01-check>", self.detail)
        self.assertIsNone(self.examine("1", "assert (")[0])
        saved = builtins.input
        self.addCleanup(lambda: setattr(builtins, "input", saved))
        builtins.input = rt._input
        self.assertEqual(self.examine("def ask(): return input()", "ask()"), (None, "The check can't answer `input()`."))

    def test_the_authors_check_leaves_nothing_behind(self):
        rt.GLOBALS["prices"] = [3]
        self.examine("prices.append(1)", "seen = len(prices)\nprint('psst')\nassert seen == 2")
        self.assertEqual(self.printed, "")
        self.assertNotIn("seen", rt.namespace("ex01"))
        self.assertNotIn("result", rt.namespace("ex01"))
        self.assertEqual(rt.GLOBALS["prices"], [3])
        self.assertIsNone(self.examine("oops", "True"), "an error has no verdict")

    def test_the_solution_gets_the_same_answers(self):
        asked = []
        saved = (builtins.input, rt._ask, rt._find_run_sync)
        self.addCleanup(lambda: (setattr(builtins, "input", saved[0]), setattr(rt, "_ask", saved[1]), setattr(rt, "_find_run_sync", saved[2])))
        rt._find_run_sync = lambda: (lambda answer: answer)
        rt.install_input(lambda prompt: asked.append(prompt) or "Ada")
        self.assert_correct("'Hi ' + input('Name? ')", "name = input()\nf'Hi {name}'", allow_input=True)
        self.assertEqual(asked, ["Name? "])
        self.assertEqual(self.check("'Hi'", "input()", allow_input=True)[0], None)

    @unittest.skipUnless(HAS_PANDAS, "pandas is not installed")
    def test_tables(self):
        setup = "import pandas as pd\ndf = pd.DataFrame({'a': [1, 2, 3], 'b': [0.3, None, 2.0]})\n"
        self.assert_correct(setup + "df.assign(b=[0.1 + 0.2, None, 2])", setup + "df")
        self.assert_correct(setup + "df.a * 2.0", setup + "df['a'] * 2")
        self.assert_correct(setup + "df.columns", setup + "pd.Index(['a', 'b'])")
        self.assert_wrong(setup + "df", setup + "df[df.a > 1]", "Your answer has 3 rows × 2 columns, but it should have 2 rows × 2 columns.")
        self.assert_wrong(setup + "df", setup + "df.rename(columns={'b': 'c'})", "Your answer doesn't have the right columns.")
        self.assert_wrong(setup + "df", setup + "df * 2", "Your answer doesn't match the solution.")
        self.assert_wrong(setup + "df.a", setup + "df[['a']]", "Your answer is of type `Series`, but it should be `DataFrame`.")
        self.assert_wrong(setup + "df", setup + "df['c'] = 1", "`df` has 3 rows × 2 columns, but it should have 3 rows × 3 columns.")

    @unittest.skipUnless(HAS_MPL, "matplotlib is not installed")
    def test_arrays_and_figures(self):
        setup = "import numpy as np\n"
        self.assert_correct(setup + "np.array([0.1 + 0.2, np.nan])", setup + "np.array([0.3, np.nan])")
        self.assert_correct(setup + "np.mean([1, 2])", "1.5")
        self.assert_correct(setup + "np.array(['a', 'b'])", setup + "np.array(list('ab'))")
        self.assert_wrong(setup + "np.array([1, 2])", setup + "np.array([1, 2, 3])",
                          "Your answer has 2 values, but it should have 3 values.")
        self.assert_wrong(setup + "np.ones((2, 2))", setup + "np.ones((2, 3))",
                          "Your answer has 2 × 2 values, but it should have 2 × 3 values.")
        self.assert_wrong(setup + "np.array([1, 2])", setup + "np.array([1, 3])", "Your answer doesn't match the solution.")
        plot = "import matplotlib.pyplot as plt\n"
        self.assert_unknown(plot + "plt.plot([1, 2])", plot + "plt.plot([1, 3])")
        self.assertEqual([event["type"] for event in self.events], ["display", "display", "verdict"],
                         "the value and the figure of the reader, but not of the solution")
        self.assert_unknown(plot + "plt.plot([1, 2])\nplt.show()", plot + "plt.plot([1, 3])\nplt.show()")


if __name__ == "__main__":
    unittest.main()
