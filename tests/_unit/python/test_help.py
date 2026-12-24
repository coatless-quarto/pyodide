"""Unit tests for what help() shows on the page."""

import contextlib
import functools
import io
import json
import os
import sys
import types
import unittest
import unittest.mock

sys.path.insert(
    0, os.path.join(os.path.dirname(__file__), "..", "..", "..", "_extensions", "pyodide")
)

import qpyodide_runtime as rt  # noqa: E402

# The worker gives the files these names.
sys.modules.setdefault("_qpyodide", rt)
import qpyodide_help as docs  # noqa: E402

sys.modules["_qpyodide_help"] = docs


def mean(a, axis=None, *, where=True):
    """
    Compute the arithmetic mean along the specified axis.

    Returns the average of the array elements, see :func:`numpy.average` and
    the ``where`` argument.

    Parameters
    ----------
    a : array_like
        Array of numbers. If `a` is not an array,
        a conversion is attempted.

        .. versionadded:: 1.7.0
    axis : None or int, optional
        Axis along which the means are computed.
    *args
        Ignored.

    Returns
    -------
    m : ndarray
        The mean.

    See Also
    --------
    average : Weighted average
    std, var

    Notes
    -----
    Two ways:

    * the sum
      over the count
    * a loop::

        for x in a:
            total += x

    .. math:: m = \\sum x / n

    Examples
    --------
    >>> mean([1, 2])
    1.5

    >>> mean([3])
    3.0
    """


def fetch(url: str, retries: int = 3) -> bytes:
    """Fetch a page.

    Args:
        url (str): Where it is. Can be
            long.
        retries (Callable[[int], bool], optional): How often to try.
        **options: The rest.

    Returns:
        bytes: What came back.

    Raises:
        ValueError: If there is no page.

    It keeps the connection open.

    Example:
        >>> fetch("a")
        b'a'
    """


def bare(x, y=[1, 2]):
    pass


class Shape:
    """A shape.

    Attributes
    ----------
    name : str
        What it is called.
    """

    def __init__(self, name="square"):
        self.name = name

    def area(self):
        """Measure the shape. It takes a while."""

    def _hidden(self):
        """Not for readers."""

    @property
    def corners(self):
        """How many corners it has."""


class Square(Shape):
    pass


def section(shown, name):
    return next(each["parts"] for each in shown["sections"] if each["name"] == name)


def names(shown):
    return [each["name"] for each in shown["sections"]]


class NumpyDoc(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.shown = docs.read(mean)

    def test_sections_come_in_order_after_a_description_and_the_usage(self):
        self.assertEqual(
            names(self.shown),
            ["Description", "Usage", "Parameters", "Returns", "See Also", "Notes", "Examples"],
        )
        self.assertEqual(
            section(self.shown, "Description"),
            [
                {"text": "Compute the arithmetic mean along the specified axis."},
                {"text": "Returns the average of the array elements, see `numpy.average` and the `where` argument."},
            ],
        )
        self.assertEqual(section(self.shown, "Usage"), [{"code": "mean(a, axis=None, *, where=True)"}])

    def test_parameters_have_a_name_a_type_and_text(self):
        [part] = section(self.shown, "Parameters")
        self.assertEqual([each["name"] for each in part["list"]], ["a", "axis", "*args"])
        self.assertEqual([each["type"] for each in part["list"]], ["array_like", "None or int, optional", ""])
        self.assertEqual(
            part["list"][0]["parts"],
            [
                {"text": "Array of numbers. If `a` is not an array, a conversion is attempted."},
                {"text": "Added in version 1.7.0."},
            ],
        )
        self.assertEqual(section(self.shown, "Returns"), [{"list": [{"name": "m", "type": "ndarray", "parts": [{"text": "The mean."}]}]}])

    def test_related_functions_have_their_text(self):
        self.assertEqual(
            section(self.shown, "See Also"),
            [{"list": [{"name": "average", "type": "", "parts": [{"text": "Weighted average"}]}, {"name": "std, var", "type": "", "parts": []}]}],
        )

    def test_lists_code_and_formulas_keep_their_shape(self):
        self.assertEqual(
            section(self.shown, "Notes"),
            [
                {"text": "Two ways:"},
                {"items": ["the sum over the count", "a loop:"]},
                {"code": "for x in a:\n    total += x"},
                {"code": "m = \\sum x / n"},
            ],
        )
        self.assertEqual(section(self.shown, "Examples"), [{"code": ">>> mean([1, 2])\n1.5\n\n>>> mean([3])\n3.0"}])


class GoogleDoc(unittest.TestCase):
    def test_sections_are_found_by_their_names(self):
        shown = docs.read(fetch)
        self.assertEqual(names(shown), ["Description", "Usage", "Parameters", "Returns", "Raises", "Examples"])
        self.assertEqual(section(shown, "Description"), [{"text": "Fetch a page."}, {"text": "It keeps the connection open."}])
        self.assertEqual(section(shown, "Usage"), [{"code": "fetch(url: str, retries: int = 3) -> bytes"}])
        [part] = section(shown, "Parameters")
        self.assertEqual(
            [(each["name"], each["type"], each["parts"][0]["text"]) for each in part["list"]],
            [
                ("url", "str", "Where it is. Can be long."),
                ("retries", "Callable[[int], bool], optional", "How often to try."),
                ("**options", "", "The rest."),
            ],
        )
        self.assertEqual(section(shown, "Returns"), [{"list": [{"name": "bytes", "type": "", "parts": [{"text": "What came back."}]}]}])
        self.assertEqual(section(shown, "Raises")[0]["list"][0]["name"], "ValueError")
        self.assertEqual(section(shown, "Examples"), [{"code": '>>> fetch("a")\nb\'a\''}])


class OtherDocs(unittest.TestCase):
    def test_without_sections_there_is_a_description(self):
        shown = docs.read(len)
        self.assertEqual(shown["title"], "len")
        self.assertEqual(shown["source"], "built-in function")
        self.assertEqual(names(shown), ["Description", "Usage"])
        self.assertEqual(section(shown, "Description"), [{"text": "Return the number of items in a container."}])

    def test_the_text_of_built_in_functions_can_hold_their_usage(self):
        def fake():
            """fake(iterable) -> value
            fake(a, b) -> value

            Get the largest one.
            """

        fake.__signature__ = "none"
        shown = docs.read(fake)
        self.assertEqual(section(shown, "Usage"), [{"code": "fake(iterable) -> value\nfake(a, b) -> value"}])
        self.assertEqual(section(shown, "Description"), [{"text": "Get the largest one."}])

    def test_names_above_indented_text_are_a_list(self):
        def split():
            """Split it.

              sep
                Where to split.

                At spaces if this is None.
              maxsplit
                How often.

            Splits from the left.
            """

        description = section(docs.read(split), "Description")
        self.assertEqual([next(iter(part)) for part in description], ["text", "list", "text"])
        self.assertEqual(
            description[1]["list"],
            [
                {"name": "sep", "type": "", "parts": [{"text": "Where to split."}, {"text": "At spaces if this is None."}]},
                {"name": "maxsplit", "type": "", "parts": [{"text": "How often."}]},
            ],
        )

    def test_functions_of_a_module_do_not_show_an_object_behind_them(self):
        import random

        shown = docs.read(random.choice)
        self.assertEqual((shown["title"], shown["source"]), ("choice", "function in random"))
        self.assertEqual(section(shown, "Usage"), [{"code": "choice(seq)"}])

    def test_long_descriptions_go_on_in_a_section_of_their_own(self):
        def long():
            pass

        long.__doc__ = "In short.\n\n" + "\n\n".join(["Word " * 60] * 4)
        shown = docs.read(long)
        self.assertEqual(names(shown), ["Description", "Usage", "Details"])
        self.assertEqual(section(shown, "Description"), [{"text": "In short."}])
        self.assertEqual(len(section(shown, "Details")), 4)

    def test_markup_of_common_packages_reads_as_text(self):
        def plot():
            """Draw *x*, a list of `.Line2D`, on `~matplotlib.axes.Axes` with ``np.*cos*``.

            Provides
              1. A line
              2. Two

            Use it:

            >>> plot()  # doctest: +SKIP

            name        size
            ----------- ----
            a           1

            See also
            --------
            scatter : Draws points of
                any size.
            """

        shown = docs.read(plot)
        self.assertEqual(
            section(shown, "Description"),
            [
                {"text": "Draw `x`, a list of `Line2D`, on `Axes` with `np.*cos*`."},
                {"text": "Provides"},
                {"items": ["A line", "Two"]},
                {"text": "Use it:"},
                {"code": ">>> plot()"},
                {"code": "name        size\n----------- ----\na           1"},
            ],
        )
        self.assertEqual(section(shown, "See Also")[0]["list"], [{"name": "scatter", "type": "", "parts": [{"text": "Draws points of any size."}]}])

    def test_objects_can_have_text_of_their_own(self):
        class Normal:
            """Any distribution."""

            def __call__(self, loc=0):
                pass

        norm = Normal()
        norm.name = "norm"
        self.assertEqual(section(docs.read(norm), "Description"), [{"text": "Any distribution."}])
        norm.__doc__ = "The normal distribution."
        shown = docs.read(norm)
        self.assertEqual((shown["title"], shown["source"]), ("norm", f"object in {__name__}"))
        self.assertEqual(section(shown, "Description"), [{"text": "The normal distribution."}])
        self.assertEqual(section(shown, "Usage"), [{"code": "norm(loc=0)"}])

    def test_the_module_is_the_one_to_import_from(self):
        inner = types.ModuleType("tools.core")
        for name, value in {"tools": types.ModuleType("tools"), "tools.core": inner, "tools._impl": types.ModuleType("tools._impl")}.items():
            sys.modules[name] = value
            self.addCleanup(sys.modules.pop, name)

        class Frame:
            def head(self):
                """Get rows."""

        Frame.__qualname__, Frame.head.__qualname__ = "Frame", "Frame.head"
        Frame.__module__ = Frame.head.__module__ = "tools.core"
        self.assertEqual(docs.read(Frame().head)["source"], "method in tools.core")
        sys.modules["tools"].Frame = Frame
        self.assertEqual(docs.read(Frame().head)["source"], "method in tools")
        Frame.__module__ = "tools._impl"
        del sys.modules["tools"].Frame
        self.assertEqual(docs.read(Frame)["source"], "class in tools")

    def test_a_function_without_text_shows_how_to_call_it(self):
        shown = docs.read(bare)
        self.assertEqual(names(shown), ["Usage"])
        self.assertEqual(section(shown, "Usage"), [{"code": "bare(x, y=[1, 2])"}])

    def test_long_calls_have_several_lines_without_types(self):
        def many(
            first_argument: "dict[str, int]" = None, second_argument: "list[tuple[str, int]]" = (1, 2),
            third_argument: "Callable[[int], bool] | None" = None, fourth_argument: "str | None" = "a, b",
            fifth_argument: "str | None" = None, sixth_argument: "str | None" = None,
        ) -> "dict[str, int]":
            pass

        [part] = section(docs.read(many), "Usage")
        self.assertEqual(
            part["code"],
            "many(first_argument=None, second_argument=(1, 2), third_argument=None,\n"
            "     fourth_argument='a, b', fifth_argument=None, sixth_argument=None)",
        )

    def test_fields_of_sphinx_are_a_list(self):
        def get():
            """Get it.

            :param str url: Where
                it is.
            :raises ValueError: If not.
            :return: A page.
            """

        self.assertEqual(
            section(docs.read(get), "Description"),
            [{"text": "Get it."}, {"items": ["`url`: Where it is.", "`ValueError`: If not.", "Returns: A page."]}],
        )


class Classes(unittest.TestCase):
    def test_methods_are_a_list_with_a_sentence_each(self):
        shown = docs.read(Shape)
        self.assertEqual((shown["title"], shown["source"]), ("Shape", f"class in {__name__}"))
        self.assertEqual(names(shown), ["Description", "Usage", "Attributes", "Methods"])
        self.assertEqual(section(shown, "Usage"), [{"code": "Shape(name='square')"}])
        self.assertEqual(section(shown, "Attributes")[0]["list"][0]["name"], "name")
        self.assertEqual(section(shown, "Methods"), [{"list": [{"name": "area", "type": "", "parts": [{"text": "Measure the shape."}]}]}])

    def test_inherited_methods_are_there_and_text_too(self):
        shown = docs.read(Square)
        self.assertEqual(section(shown, "Methods")[0]["list"][0]["name"], "area")
        self.assertEqual(section(docs.read(dict), "Methods")[0]["list"][0]["name"], "clear")

    def test_values_show_their_class_and_methods_their_owner(self):
        self.assertEqual(docs.read([1, 2])["title"], "list")
        self.assertEqual(docs.read(Square())["title"], "Square")
        self.assertEqual(docs.read(Square().area)["title"], "Square.area")
        self.assertEqual(docs.read(Shape.corners)["source"], "attribute")

    def test_no_link_between_the_parts_of_a_page_and_its_length(self):
        self.assertLess(len(json.dumps(docs.read(str))), 20_000)


class Modules(unittest.TestCase):
    def test_functions_and_classes_are_lists(self):
        module = types.ModuleType("tools", "Tools for shapes.\n\nUse them well.")
        for obj in (mean, Shape):
            setattr(module, obj.__name__, obj)
        module.os = os
        module.path = os.path.join
        module.__all__ = ["mean", "Shape"]
        shown = docs.read(module)
        self.assertEqual((shown["title"], shown["source"]), ("tools", "module"))
        self.assertEqual(names(shown), ["Description", "Functions", "Classes"])
        self.assertEqual(section(shown, "Functions")[0]["list"], [{"name": "mean", "type": "", "parts": [{"text": "Compute the arithmetic mean along the specified axis."}]}])
        self.assertEqual(section(shown, "Classes")[0]["list"][0]["name"], "Shape")

    def test_what_a_module_imports_is_left_out(self):
        listed = [each["name"] for part in section(docs.read(contextlib), "Functions") for each in part["list"]]
        self.assertIn("suppress", [*listed, *[each["name"] for each in section(docs.read(contextlib), "Classes")[0]["list"]]])
        self.assertNotIn("wraps", listed)

    def test_a_title_with_a_line_under_it_is_not_a_section(self):
        module = types.ModuleType("tools", "Tools\n=====\n\nProvides shapes.\n\nHow to start\n------------\nImport it.")
        shown = docs.read(module)
        self.assertEqual(names(shown), ["Description", "How to start"])


class Hook(unittest.TestCase):
    def setUp(self):
        self.sent = []
        old = rt._emit
        rt.set_emit(lambda event: self.sent.append(json.loads(event)))
        self.addCleanup(rt.set_emit, old)
        self.plain = []
        self.help = rt.Help(lambda *args: self.plain.append(args))

    def test_help_shows_the_sections(self):
        self.assertIsNone(self.help(mean))
        [event] = self.sent
        self.assertEqual(event["type"], "display")
        self.assertEqual(json.loads(event["data"][rt.HELP_MIME])["title"], "mean")
        self.assertEqual(self.plain, [])

    def test_names_work_like_objects(self):
        self.help("textwrap.dedent")
        self.assertEqual(json.loads(self.sent[0]["data"][rt.HELP_MIME])["title"], "dedent")

    def test_the_rest_stays_text(self):
        self.help("if")
        self.help()
        self.help("no.such.thing")
        self.assertEqual(self.plain, [("if",), (), ("no.such.thing",)])
        self.assertEqual(self.sent, [])

    def test_code_that_captures_its_output_gets_the_text(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.help(mean)
        self.assertEqual((self.plain, self.sent), ([(mean,)], []))
        self.help(mean)
        self.assertEqual((len(self.plain), len(self.sent)), (1, 1))

        # Pyodide makes new streams once the page listens to them.
        stream = io.StringIO()
        with unittest.mock.patch.multiple(sys, stdout=stream, __stdout__=stream):
            self.help(mean)
        self.assertEqual((len(self.plain), len(self.sent)), (1, 2))

    def test_trouble_with_reading_it_leads_back_to_text(self):
        class Odd:
            @property
            def __class__(self):
                raise RuntimeError("no")

        odd = Odd()
        self.help(odd)
        self.assertEqual(len(self.plain) + len(self.sent), 1)

        read, docs.read = docs.read, lambda obj: 1 / 0
        self.addCleanup(setattr, docs, "read", read)
        self.help(mean)
        self.assertEqual(self.plain[-1], (mean,))


class RealPackages(unittest.TestCase):
    """Whatever the standard library has can be read, and quickly."""

    def test_everything_public_can_be_read(self):
        import collections
        import datetime
        import random
        import statistics

        for module in (collections, datetime, random, statistics, functools, json, io):
            for name in dir(module):
                if not name.startswith("_"):
                    with self.subTest(module=module.__name__, name=name):
                        shown = docs.read(getattr(module, name))
                        if shown is not None:
                            json.dumps(shown)


if __name__ == "__main__":
    unittest.main()
