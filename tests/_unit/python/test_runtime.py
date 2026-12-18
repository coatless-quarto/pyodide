"""Unit tests for the Python runtime that runs inside the Pyodide worker.

They run under plain CPython: everything that needs Pyodide itself (code
evaluation, the virtual filesystem) is exercised by the browser tests.
"""

import builtins
import json
import os
import sys
import unittest

sys.path.insert(
    0, os.path.join(os.path.dirname(__file__), "..", "..", "..", "_extensions", "pyodide")
)

import qpyodide_runtime as rt  # noqa: E402

try:
    import matplotlib

    matplotlib.use("agg")
    import matplotlib.pyplot as plt

    HAS_MPL = True
except ImportError:  # pragma: no cover - depends on the machine
    HAS_MPL = False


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


class MimeBundleTests(unittest.TestCase):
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


class InputGuardTests(unittest.TestCase):
    def setUp(self):
        self.original_input = builtins.input

    def tearDown(self):
        builtins.input = self.original_input

    def test_input_guard(self):
        rt.install_input_guard()
        with self.assertRaisesRegex(
            RuntimeError,
            r"^input\(\) isn't available in quarto-pyodide cells\. Assign the value in code instead\.$",
        ):
            input()


class HookTests(unittest.TestCase):
    def test_altair_uses_the_standard_html_template(self):
        # The universal template loads vega only after its script returns, and
        # vega then registers with Monaco's AMD loader instead of creating its
        # globals. The standard template loads it with plain script tags.
        calls = []

        class Renderers:
            def enable(self, *args, **kwargs):
                calls.append((args, kwargs))

        class Altair:
            renderers = Renderers()

        rt._hook_altair(Altair())
        self.assertEqual(calls, [(("html",), {"template": "standard", "fullhtml": False})])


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

    def test_figure_as_a_value_becomes_png_and_closes(self):
        fig = plt.figure()
        data, _ = rt.mime_bundle(fig)
        self.assertIn("image/png", data)
        self.assertEqual(plt.get_fignums(), [])


if __name__ == "__main__":
    unittest.main()
