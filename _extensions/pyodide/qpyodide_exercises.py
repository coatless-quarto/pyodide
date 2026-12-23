"""The Python side of exercises: a fresh start for each run, and checking
answers against their solution or with the author's own code.

Only pages with exercises carry this file. The page's worker puts it next to
the runtime as the module `_qpyodide_exercises`, and the runtime imports it when
an exercise first runs.
"""

import ast
import cmath
import contextlib
import copy
import functools
import io
import numbers
import sys
import traceback
import types
import warnings

import _qpyodide as runtime

UNCHECKED_MESSAGE = "This answer can't be checked automatically. Compare it with the solution."
SETUP_NOTE = (
    "Your code hasn't run yet: the setup of this exercise stopped with an error. "
    "If it builds on cells above, run those first."
)
ALMOST = "Almost. Check the spaces and capital letters."
NO_VALUE = (
    "The last line gives `None`. If it calls a function, make sure that the function returns something."
)

#: How far apart two numbers may be and still count as the same.
TOLERANCE = {"rtol": 1e-8, "atol": 1e-12}

_MISSING = object()

#: What the runs of each exercise have put into its namespace: for each name,
#: what was there before and what the exercise left.
_REPLACED = {}

#: What the setup of each exercise has defined.
_PREPARED = {}

#: The exercises that have run in their namespace, each with the names that the
#: functions of its setup may need.
_BEGUN = {}


class CannotCompare(Exception):
    """Python can't tell whether the answer is the same as the solution's."""


def _remember(envir, label, before):
    """Note what a run of the exercise `label` changed in its namespace."""
    replaced = _REPLACED.setdefault((envir or "global", label), {})
    space = runtime.namespace(envir)
    for name in before.keys() | space.keys():
        old, value = before.get(name, _MISSING), space.get(name, _MISSING)
        if value is old:
            continue
        if name in replaced and replaced[name][1] is old:
            old = replaced[name][0]
        replaced[name] = old, value


def has_begun(label, envir):
    """Whether there is a run of the exercise to go on from."""
    return (envir or "global", label) in _BEGUN


def _start_over(envir, label):
    """Undo what earlier runs of the exercise defined, such as `sum = 0`."""
    space = runtime.namespace(envir)
    for name, (old, value) in _REPLACED.pop((envir or "global", label), {}).items():
        # Unless another cell has changed it since.
        if space.get(name, _MISSING) is not value:
            continue
        if old is _MISSING:
            space.pop(name, None)
        else:
            space[name] = old


def _names(tree):
    """The variables that the code names."""
    return {node.id for node in ast.walk(tree) if isinstance(node, ast.Name)}


def _copies(names, space):
    """Copies of the variables in `space` that have these names."""
    copies, copied = {}, {}
    for name in names:
        try:
            value = space[name]
        except KeyError:
            continue
        try:
            value = copy.deepcopy(value, copied)
        except Exception:  # noqa: BLE001 - modules, for one, can't be copied
            pass
        copies[name] = value
    return copies


def _untouched(mine, original):
    """Whether a copy is still like its original, as far as Python can tell."""
    try:
        if callable(getattr(mine, "equals", None)):
            return bool(mine.equals(original))
        same = mine == original
        return bool(same.all() if hasattr(same, "all") else same)
    except Exception:  # noqa: BLE001 - not every object can be compared
        return False


async def _out_of_sight(label, code, space, evaluate, answers=None):
    """Run code that belongs to the exercise. Return its last value and what it printed.

    `input()` gives it the `answers` that the reader gave, if there are any to give.
    """

    def replay():
        if not answers:
            raise CannotCompare
        return answers.pop(0)

    emit, runtime._emit = runtime._emit, None
    allow_input, runtime._allow_input = runtime._allow_input, False
    runtime._replay = None if answers is None else replay
    printed = io.StringIO()
    runtime.register_source(code, label)
    try:
        with contextlib.redirect_stdout(printed), contextlib.redirect_stderr(io.StringIO()):
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                value = await evaluate(code, space, label)
    finally:
        runtime._emit, runtime._replay, runtime._allow_input = emit, None, allow_input
        pyplot = sys.modules.get("matplotlib.pyplot")
        if pyplot is not None:
            pyplot.close("all")
    return value, printed.getvalue()


class Prepared:
    """What the setup of an exercise has defined.

    `pieces` is its code. `shared` are the variables of other cells that it names.
    The names in `used` are those that its functions may need when they are called.
    """

    def __init__(self, pieces, space, shared, used, values):
        self.pieces = pieces
        self.space = space
        self.shared = shared
        self.used = used
        self.values = values

    def lasts(self):
        """Whether the setup would do the same again, and nobody can change what it did."""
        try:
            copy.deepcopy({name: value for name, value in self.values.items() if not _is_module(value)})
        except Exception:  # noqa: BLE001 - such as a generator or a connection to a database
            return False
        return all(map(_is_module, self.shared.values()))

    def put_into(self, space):
        space.update(self.values)
        self.move_functions(space)

    def move_functions(self, space):
        """Let the functions use the variables in `space`, as if they were defined there."""
        for name, value in self.values.items():
            if isinstance(value, types.FunctionType) and value.__globals__ is self.space:
                moved = types.FunctionType(
                    value.__code__, space, value.__name__, value.__defaults__, value.__closure__
                )
                moved.__dict__.update(value.__dict__)
                # Since Python 3.14, annotations wait until somebody asks for them.
                notes = "__annotate__" if hasattr(value, "__annotate__") else "__annotations__"
                for attribute in ("__kwdefaults__", notes):
                    setattr(moved, attribute, getattr(value, attribute))
                space[name] = moved


def _is_module(value):
    return isinstance(value, types.ModuleType)


async def prepare(label, setup, evaluate, inherit=True):
    """What the exercise `label` starts from: the pieces of code in `setup`, run in order.

    They run only if the result could differ from the last time.
    """
    pieces = [(name, code) for name, code in setup]
    names, used = set(), set()
    for _, code in pieces:
        with contextlib.suppress(SyntaxError):  # It shows when the code runs.
            tree = ast.parse(code)
            names |= _names(tree)
            for node in ast.walk(tree):
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
                    used |= _names(node)
    page = runtime.GLOBALS if inherit else {}
    shared = {name: page[name] for name in names if name in page and name != "__name__"}
    last = _PREPARED.pop(label, None)
    if last and last.pieces == pieces and last.shared.keys() == shared.keys():
        if all(last.shared[name] is value for name, value in shared.items()):
            _PREPARED[label] = last
            return last

    space = runtime.Environment(__name__="__main__")
    space.inherit = inherit
    copies = _copies(shared, page)
    space.update(copies)
    for name, code in pieces:
        try:
            await _out_of_sight(name, code, space, evaluate)
        except Exception as exc:
            exc.add_note(f"\n{SETUP_NOTE}")
            exc._qpyodide_label = name
            raise
    values = {
        name: value
        for name, value in space.items()
        if name not in ("__name__", "__builtins__")
        and not (name in copies and value is copies[name] and _untouched(value, page[name]))
    }
    prepared = Prepared(pieces, space, shared, used, values)
    if prepared.lasts():
        _PREPARED[label] = prepared
    return prepared


def _plain(obj):
    """Python's own number for one of numpy's."""
    numpy = sys.modules.get("numpy")
    return obj.item() if numpy is not None and isinstance(obj, numpy.generic) else obj


def _is_number(obj):
    return isinstance(obj, numbers.Number) and not isinstance(obj, bool)


def _kind(obj):
    # By name, as the reader's code and the solution each define their own.
    return type(obj).__module__, type(obj).__qualname__


def _same_number(mine, right):
    if mine == right or (mine != mine and right != right):
        return True
    if isinstance(mine, numbers.Integral) and isinstance(right, numbers.Integral):
        return False
    try:
        return cmath.isclose(mine, right, rel_tol=TOLERANCE["rtol"], abs_tol=TOLERANCE["atol"])
    except OverflowError:
        return False


def _same_table(mine, right):
    """Whether two pandas objects are equal, or None for anything else."""
    pandas = sys.modules.get("pandas")
    if pandas is None:
        return None
    options = {"check_names": False, "rtol": TOLERANCE["rtol"], "atol": TOLERANCE["atol"]}
    if isinstance(mine, pandas.DataFrame):
        compare = functools.partial(pandas.testing.assert_frame_equal, check_dtype=False)
    elif isinstance(mine, pandas.Series):
        compare = functools.partial(pandas.testing.assert_series_equal, check_dtype=False)
    elif isinstance(mine, pandas.Index):
        compare = functools.partial(pandas.testing.assert_index_equal, exact=False)
    else:
        return None
    try:
        compare(mine, right, **options)
    except AssertionError:
        return False
    return True


def _same(mine, right):
    """Whether two values are equal, give or take rounding."""
    mine, right = _plain(mine), _plain(right)
    if mine is right:
        return True
    if _is_number(mine) and _is_number(right):
        return _same_number(mine, right)
    if isinstance(mine, dict) and isinstance(right, dict):
        return mine.keys() == right.keys() and all(_same(mine[key], right[key]) for key in right)
    if _kind(mine) != _kind(right):
        return False
    if isinstance(right, (list, tuple)):
        return len(mine) == len(right) and all(map(_same, mine, right))
    numpy = sys.modules.get("numpy")
    if numpy is not None and isinstance(right, numpy.ndarray):
        if mine.shape != right.shape:
            return False
        try:
            return bool(numpy.allclose(mine, right, equal_nan=True, **TOLERANCE))
        except TypeError:
            return bool(numpy.array_equal(mine, right))
    tables = _same_table(mine, right)
    if tables is not None:
        return tables
    _require_comparable(right)
    if type(right).__module__ == "__main__":
        return _same(vars(mine), vars(right))
    equals = getattr(mine, "equals", None)
    return bool(equals(right) if callable(equals) else mine == right)


def _require_comparable(obj):
    """Raise CannotCompare for what is only equal to itself, such as a plot."""
    if isinstance(obj, (list, tuple)):
        for item in obj:
            _require_comparable(item)
        return
    # An object of the reader's own class is compared by its attributes.
    if type(obj).__module__ == "__main__":
        comparable = hasattr(obj, "__dict__")
    elif isinstance(obj, type):
        comparable = obj.__module__ != "__main__"
    else:
        comparable = obj is None or type(obj).__eq__ is not object.__eq__
    if not comparable:
        raise CannotCompare


def _squash(text):
    return "".join(text.split()).casefold()


def _lines(text):
    """Printed text without what nobody sees: spaces at the ends of lines and empty lines around it."""
    return "\n".join(line.rstrip() for line in text.split("\n")).strip("\n")


def _difference(mine, right, subject):
    """How a wrong value differs from the right one, without giving it away."""
    mine, right = _plain(mine), _plain(right)
    if _kind(mine) != _kind(right) and not (_is_number(mine) and _is_number(right)):
        return f"{subject} is of type `{type(mine).__name__}`, but it should be `{type(right).__name__}`."
    if isinstance(right, str) and _squash(mine) == _squash(right):
        return ALMOST
    if runtime._size(mine) != runtime._size(right):
        size, expected = (
            text if text[-1].isalpha() else f"{text} values"
            for text in (runtime._size(mine) or "1 value", runtime._size(right) or "1 value")
        )
        return f"{subject} has {size}, but it should have {expected}."
    if hasattr(right, "columns") and list(mine.columns) != list(right.columns):
        return f"{subject} doesn't have the right columns."
    if isinstance(right, (list, tuple, set, frozenset, dict)) and len(mine) != len(right):
        return f"{subject} has {len(mine)} item{'' if len(mine) == 1 else 's'}, but it should have {len(right)}."
    return f"{subject} doesn't match the solution."


def _assigned(target):
    """The variables that an assignment to `target` changes."""
    if isinstance(target, ast.Name):
        return [target.id]
    if isinstance(target, (ast.Tuple, ast.List)):
        return [name for item in target.elts for name in _assigned(item)]
    if isinstance(target, (ast.Attribute, ast.Subscript, ast.Starred)):
        return _assigned(target.value)
    return []


def _answer_names(tree):
    """The variables that the solution sets last. They hold its answer if it shows nothing."""
    for statement in reversed(tree.body):
        targets = []
        if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            break
        if isinstance(statement, ast.Assign):
            targets = statement.targets
        elif isinstance(statement, (ast.AugAssign, ast.AnnAssign)):
            targets = [statement.target]
        elif isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Call):
            # A method such as `prices.sort()`. Its object changes.
            if isinstance(statement.value.func, ast.Attribute):
                targets = [statement.value.func.value]
        names = [name for target in targets for name in _assigned(target)]
        if names:
            return names
    raise CannotCompare


class _Tee(io.StringIO):
    """Keeps a copy of what goes to a stream."""

    def __init__(self, stream):
        super().__init__()
        self._stream = stream

    def write(self, text):
        self._stream.write(text)
        return super().write(text)

    def flush(self):
        self._stream.flush()


class Answer:
    """Code by the author that gives an answer to compare the reader's with: the
    solution or a common mistake."""

    def __init__(self, kind, code, label, space, prepared=None):
        self.kind = kind
        self.code = code
        # It has copies of its own, made before the reader's code runs.
        self.space = {"__name__": "__main__"}
        try:
            self.tree = ast.parse(code, f"<{label}-{kind}>")
        except SyntaxError:
            self.tree = None
            return
        self.space.update(_copies(_names(self.tree) | (prepared.used if prepared else set()), space))
        if prepared:
            prepared.move_functions(self.space)


class Attempt:
    """One run of an exercise.

    Create it before the reader's code runs. The code starts from what other
    cells have defined, without what earlier runs of the exercise left. It gets
    copies, so it can't change them for the rest of the page, unless the
    exercise shares the page's environment. If the exercise has a setup, it also
    starts from what that has `prepared`. To `go_on` where the last run ended, it
    leaves everything in place.

    With a solution, the attempt goes on to compare what the two do, and looks
    for a wrong answer among the `mistakes`. With `checks`, code by the author,
    that decides instead.
    """

    def __init__(self, code, label, envir, solution=None, checks=None, mistakes=None, prepared=None, go_on=False):
        self.code = code
        self.label = label
        self.envir = envir
        self.checks = checks
        self.space = runtime.namespace(envir)
        self.checked = solution is not None or checks is not None
        self.printed = _Tee(sys.stdout) if self.checked else None
        self.copies = {}
        own = self.space is not runtime.GLOBALS
        if (own or self.checked) and not go_on:
            _start_over(envir, label)
        if prepared:
            prepared.put_into(self.space)
        begun = envir or "global", label
        if not go_on:
            _BEGUN[begun] = prepared.used if prepared else set()
        if solution is not None:
            self.solution = Answer("solution", solution, label, self.space, prepared)
            self.mistakes = [
                Answer(f"mistake-{number}", mistake, label, self.space, prepared)
                for number, mistake in enumerate(mistakes or (), 1)
            ]
        self.before = dict(self.space)
        if own:
            self.copy(code, _BEGUN[begun])

    def copy(self, code, used):
        """Put copies of the variables that the code uses in the place of the originals."""
        try:
            copies = _copies(_names(ast.parse(code)) | used, self.space)
        except SyntaxError:
            return
        for name, value in copies.items():
            original = self.space[name]
            if value is not original:
                self.copies[name] = value, original
                self.space[name] = value

    def listen(self):
        """Keep what the reader's code prints, if it is to be checked."""
        return contextlib.redirect_stdout(self.printed) if self.checked else contextlib.nullcontext()

    def finish(self):
        """Drop the copies that the code only read, and note the rest for the next run to undo."""
        for name, (mine, original) in self.copies.items():
            if self.space.get(name) is mine and _untouched(mine, original):
                if name in self.before:
                    self.space[name] = original
                else:
                    del self.space[name]
        _remember(self.envir, self.label, self.before)

    async def out_of_sight(self, kind, code, space, evaluate):
        """Run code that comes after the reader's, with the same answers to `input()`."""
        return await _out_of_sight(f"{self.label}-{kind}", code, space, evaluate, list(runtime._answers))

    async def compare(self, code, mine, answer, evaluate):
        """How the reader's answer differs from another, or None if it doesn't."""
        if answer.tree and ast.dump(code) == ast.dump(answer.tree):
            return None
        right, right_printed = await self.out_of_sight(answer.kind, answer.code, answer.space, evaluate)
        printed = self.printed.getvalue()
        if right is not None:
            _require_comparable(right)
            if mine is not None:
                return None if _same(mine, right) else _difference(mine, right, "Your answer")
            if not printed.strip():
                if code.body and isinstance(code.body[-1], ast.Expr):
                    return NO_VALUE
                return "Your code doesn't show an answer. Put it on the last line."
            return self.misprint([printed], [str(right), runtime._plain_repr(right)])
        if right_printed.strip():
            texts = [printed] if mine is None else [printed + str(mine), printed + runtime._plain_repr(mine)]
            if not any(text.strip() for text in texts):
                return "Your code doesn't print anything."
            return self.misprint(texts, [right_printed])
        for name in _answer_names(answer.tree):
            right = answer.space.get(name)
            if right is None or isinstance(right, types.ModuleType):
                raise CannotCompare
            _require_comparable(right)
            try:
                mine = self.space[name]
            except KeyError:
                return f"Your code doesn't define `{name}`."
            if not _same(mine, right):
                return _difference(mine, right, f"`{name}`")
        return None

    @staticmethod
    def misprint(texts, expected):
        if {_lines(text) for text in texts} & {_lines(text) for text in expected}:
            return None
        if {_squash(text) for text in texts} & {_squash(text) for text in expected}:
            return ALMOST
        return "What your code prints doesn't match the solution."

    async def examine(self, mine, evaluate):
        """Let the author's code decide. It sees what the reader's code has left."""
        given = {"output": self.printed.getvalue(), "user_code": self.code}
        # Without a last value, `result` may be a variable of the reader's.
        if mine is not None or "result" not in self.space:
            given["result"] = mine
        space = runtime.Environment({**self.space, **given})
        space.inherit = getattr(self.space, "inherit", True)
        try:
            value, _ = await self.out_of_sight("check", self.checks, space, evaluate)
        except AssertionError as exc:
            return {"correct": False, "message": str(exc)}
        except CannotCompare:
            return {"correct": None, "message": "The check can't answer `input()`."}
        except Exception as exc:  # noqa: BLE001 - whose mistake is it?
            error = "".join(traceback.format_exception_only(exc)).strip().replace("`", "'")
            files = {frame.filename for frame in traceback.extract_tb(exc.__traceback__)}
            if f"<{self.label}>" in files:
                message = f"Your code stops with an error when it is checked: `{error}`."
                return {"correct": False, "message": message}
            detail = runtime.clean_traceback(exc, f"{self.label}-check")
            if isinstance(exc, NameError):
                return {"correct": False, "message": f"Your code doesn't define `{exc.name}`.", "detail": detail}
            return {"correct": None, "message": f"The check stopped with an error: `{error}`.", "detail": detail}
        value = _plain(value)
        if isinstance(value, dict) and "correct" in value:
            return {"correct": bool(value["correct"]), "message": str(value.get("message") or "")}
        return {"correct": value is not False, "message": ""}

    async def recognize(self, code, mine, evaluate):
        """Which common mistake a wrong answer is, if any."""
        failed = {}
        for index, mistake in enumerate(self.mistakes):
            try:
                if await self.compare(code, mine, mistake, evaluate) is None:
                    return {"mistake": index}
            except CannotCompare:
                pass
            except Exception as exc:  # noqa: BLE001 - not the reader's mistake
                failed["detail"] = runtime.clean_traceback(exc, f"{self.label}-{mistake.kind}")
        return failed

    async def verdict(self, mine, evaluate):
        """Whether the answer is correct, or None if that can't be told."""
        try:
            if self.checks is not None:
                return await self.examine(mine, evaluate)
            code = ast.parse(self.code)
            difference = await self.compare(code, mine, self.solution, evaluate)
            if difference is None:
                return {"correct": True, "message": ""}
            return {"correct": False, "message": difference, **await self.recognize(code, mine, evaluate)}
        except CannotCompare:
            return {"correct": None, "message": UNCHECKED_MESSAGE}
        except Exception as exc:  # noqa: BLE001 - not the reader's mistake
            detail = runtime.clean_traceback(exc, f"{self.label}-solution")
            return {"correct": None, "message": UNCHECKED_MESSAGE, "detail": detail}
