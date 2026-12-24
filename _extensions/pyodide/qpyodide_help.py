"""What help() shows on the page: the documentation of an object by its sections,
instead of all of it as text.

The page's worker puts this file next to the runtime as the module
`_qpyodide_help`, and the runtime imports it when a cell first asks for help.

Sections consist of parts, which are one of

    {"text": "One paragraph, with `code`"}
    {"code": "Lines that keep their shape"}
    {"items": ["Text", ...]}
    {"list": [{"name": "x", "type": "int", "parts": [...]}, ...]}
"""

import inspect
import pydoc
import re
import sys
import textwrap
import types
import warnings

import _qpyodide as runtime

#: Longer lines of code scroll on a slide.
LINE = 72
#: Descriptions with more letters go on in a section of their own.
DESCRIPTION = 700
#: With types, a call may have this many letters.
TYPED_CALL = 180

#: The sections that Google style docstrings name without underlining them.
GOOGLE = {
    "args": "Parameters",
    "arguments": "Parameters",
    "params": "Parameters",
    "parameters": "Parameters",
    "keyword args": "Other Parameters",
    "keyword arguments": "Other Parameters",
    "other parameters": "Other Parameters",
    "attributes": "Attributes",
    "methods": "Methods",
    "return": "Returns",
    "returns": "Returns",
    "yield": "Yields",
    "yields": "Yields",
    "raises": "Raises",
    "warns": "Warns",
    "warning": "Warnings",
    "warnings": "Warnings",
    "note": "Notes",
    "notes": "Notes",
    "example": "Examples",
    "examples": "Examples",
    "references": "References",
    "see also": "See Also",
}

#: Sections that list things with a name.
LISTS = (
    "Parameters", "Other Parameters", "Attributes", "Methods", "Returns", "Yields",
    "Receives", "Raises", "Warns", "See Also",
)  # fmt: skip

_NAMES = re.compile(r"\*{0,2}[A-Za-z_]\w*(?:, \*{0,2}[A-Za-z_]\w*)*")
_BULLET = re.compile(r"\s*(?:[-*+•]|\d+[.)]|\(?[a-z\d]\))\s+")
_FIELD = re.compile(r":(\w[^:`]*):(?:\s+|$)")
_DIRECTIVE = re.compile(r"\.\.\s+([\w:-]+)::\s*(.*)")

#: Directives with code or a formula, and those with nothing to read.
_CODE = ("math", "code", "code-block", "sourcecode", "ipython", "plot", "parsed-literal", "doctest", "testcode")
_EMPTY = ("image", "figure", "index", "toctree", "currentmodule", "module", "autosummary", "highlight", "only")
_VERSIONS = {"versionadded": "Added in", "versionchanged": "Changed in", "deprecated": "Deprecated since"}


# --------------------------------------------------------------------------
# Text


def _inline(text):
    """One paragraph, with nothing but backticks around code."""
    text = " ".join(text.split())
    # Names of other objects, which may say how to show them.
    text = re.sub(r":[\w:+-]+:`([^`<]+?)\s*<[^`>]*>`", r"`\1`", text)
    text = re.sub(r":[\w:+-]+:`~(?:[^`]*\.)?([^`.]+)`", r"`\1`", text)
    text = re.sub(r":[\w:+-]+:`([^`]*)`", r"`\1`", text)
    text = re.sub(r"``(.+?)``", r"`\1`", text)
    # Links
    text = re.sub(r"`([^`<]+?)\s*<[^`>]*>`__?", r"\1", text)
    text = re.sub(r"`([^`]+)`__?(?!\w)", r"\1", text)
    text = re.sub(r"`~(?:[\w.]*\.)?(\w+)`", r"`\1`", text)
    text = re.sub(r"`\.(?=[A-Za-z_])", "`", text)
    # Everything else is about the text around the code.
    pieces = text.split("`")
    for i in range(0, len(pieces), 2):
        piece = re.sub(r"\*\*(\w[^*]*?)\*\*", r"\1", pieces[i])
        piece = re.sub(r"(?<![\w*\\])\*(\w+)\*(?![\w*])", r"`\1`", piece)
        pieces[i] = re.sub(r"\\([*_\\|])", r"\1", piece)
    return "`".join(pieces)


def _field(line):
    """A line such as `:param int x: How many` as text."""
    match = _FIELD.match(line)
    kind, *rest = match[1].split()
    text = line[match.end() :]
    if rest:
        return f"`{rest[-1]}`: {text}"
    return f"{ {'return': 'Returns', 'rtype': 'Return type'}.get(kind, kind.capitalize()) }: {text}"


def _items(rows, begins):
    """Put the rows of a list into one text for each item."""
    items = []
    for row in rows:
        if begins(row) or not items:
            items.append(row)
        else:
            items[-1] += " " + row
    return items


def _definitions(rows):
    """Names that have more indented text below them, or None if this is anything else."""
    entries = []
    for i, row in enumerate(rows):
        if row[0].isspace():
            entries[-1][1].append(row) if entries else None
        elif _NAMES.fullmatch(row) and i + 1 < len(rows) and rows[i + 1][0].isspace() and not _BULLET.match(rows[i + 1]):
            entries.append((row, []))
        else:
            return None
    return [_entry(name, "", parts_of(text)) for name, text in entries] or None


def _depth(row):
    return len(row) - len(row.lstrip())


def _dedent(rows):
    return textwrap.dedent("\n".join(rows)).strip("\n").splitlines()


def _is_table(rows):
    return any(re.fullmatch(r"\s*(?:[=-]{2,}\s+)+[=-]{2,}\s*|\s*\+[-=+]+\+\s*", row) for row in rows)


def parts_of(rows):
    """Read text in reStructuredText, which most docstrings use a little of."""
    parts = []
    # Whether indented blocks belong to the code or the note above them.
    literal = dropping = False
    # How far to the right the names of the last list are
    depth = 0

    def add(kind, value):
        last = parts[-1] if parts else {}
        if kind == "code":
            value = re.sub(r"[ \t]*# doctest:.*", "", value)
        if kind == "code" and last.get("code", "").startswith(">>>") and value.startswith(">>>"):
            last["code"] += "\n\n" + value
        elif kind in ("items", "list") and kind in last:
            last[kind] += value
        elif value:
            parts.append({kind: value})

    def add_text(rows):
        nonlocal literal
        text = _inline(" ".join(rows))
        literal = text.endswith("::")
        if text != "::":
            add("text", text[:-1] if literal else text)

    blocks = re.split(r"\n\s*\n", "\n".join(_dedent(rows)))
    while blocks:
        block = blocks.pop(0)
        rows = [row.rstrip() for row in block.splitlines() if row.strip()]
        if not rows:
            continue
        indented = all(row[0].isspace() for row in rows)
        if indented and dropping:
            continue
        if parts and "list" in parts[-1] and _depth(rows[0]) > depth:
            # More about the last name, and maybe other names after it
            end = next((i for i, row in enumerate(rows) if _depth(row) <= depth), len(rows))
            parts[-1]["list"][-1]["parts"] += parts_of(rows[:end])
            rows = rows[end:]
            if not rows:
                continue
        if indented and literal:
            add("code", "\n".join(_dedent(rows)))
            continue
        literal = dropping = False
        first = rows[0].strip()

        directive = _DIRECTIVE.match(first)
        if directive:
            name, argument = directive.groups()
            # What belongs to it is indented, and may come after an empty line.
            body = [row for row in _dedent(rows[1:]) if not _FIELD.match(row)]
            if name in _EMPTY:
                dropping = True
            elif name in _CODE:
                literal = True
                add("code", "\n".join(([argument] if name == "math" and argument else []) + body))
            elif name in _VERSIONS:
                version, _, text = argument.partition(" ")
                add_text([f"{_VERSIONS[name]} version {version}.", text, *body])
            else:
                add_text([f"{name.capitalize()}:", argument, *body])
            continue
        if re.match(r"\.\.\s+\[", first):
            for note in _items([row.strip() for row in rows], lambda row: row.startswith(".. [")):
                add("items", [_inline(re.sub(r"^\.\.\s+", "", note))])
            continue
        if first.startswith(".."):
            dropping = True
            continue

        definitions = _definitions(_dedent(rows))
        if definitions:
            depth = _depth(rows[0])
            add("list", definitions)
            continue
        example = next((i for i, row in enumerate(rows) if row.lstrip().startswith(">>>")), None)
        if example is not None:
            if example:
                add_text(rows[:example])
                literal = False
            add("code", "\n".join(_dedent(rows[example:])))
        elif _is_table(rows) or (indented and len(rows) > 1 and not _BULLET.match(rows[0])):
            add("code", "\n".join(_dedent(rows)))
        elif _FIELD.match(first):
            fields = _items([row.strip() for row in rows], _FIELD.match)
            add("items", [_inline(_field(field)) for field in fields])
        else:
            bullet = next((i for i, row in enumerate(rows) if _BULLET.match(row)), None)
            if bullet is None or (bullet and rows[bullet - 1][-1] not in ":." and _depth(rows[bullet]) <= _depth(rows[0])):
                add_text(rows)
                continue
            if bullet:
                add_text(rows[:bullet])
            texts = _items(rows[bullet:], lambda row: _BULLET.match(row) and _depth(row) <= _depth(rows[bullet]))
            items = [_inline(_BULLET.sub("", text, count=1)) for text in texts]
            literal = items[-1].endswith("::")
            if literal:
                items[-1] = items[-1][:-1]
            add("items", items)
    return parts


# --------------------------------------------------------------------------
# Sections


def _split(doc):
    """The rows above and between the sections, and each section with its name, style and rows."""
    rows = doc.splitlines()
    if len(rows) > 1 and re.fullmatch(r"=+\s*", rows[1]):
        # The title of a module
        rows = rows[2:]
    intro, sections = [], []
    into = intro
    skip = False
    for i, row in enumerate(rows):
        after = rows[i + 1 : i + 2]
        begins = bool(row.strip()) and not row[0].isspace()
        if skip:
            skip = False
        elif begins and after and re.fullmatch(r"-{3,}\s*", after[0]):
            into = []
            name = row.strip().rstrip(":")
            sections.append((GOOGLE.get(name.lower(), name), "numpy", into))
            skip = True
        elif begins and _is_google(row, rows[i + 1 :]):
            into = []
            sections.append((GOOGLE[row.strip()[:-1].lower()], "google", into))
        elif begins and sections and sections[-1][1] == "google" and into is not intro:
            # Google style sections end with their indentation.
            into = intro
            intro += ["", row]
        else:
            into.append(row)
    return intro, sections


def _is_google(row, following):
    name = row.strip()
    if not name.endswith(":") or name[:-1].lower() not in GOOGLE:
        return False
    content = next((each for each in following if each.strip()), "")
    return content[:1].isspace()


def _entry(name, type="", parts=()):
    return {"name": name.replace("\\", ""), "type": _inline(type), "parts": list(parts)}


def _numpy_list(name, rows):
    """`x : int` with a text below it, for each entry."""
    entries = []
    for row in _dedent(rows):
        if row and not row[0].isspace():
            entries.append((row.strip(), []))
        elif entries:
            entries[-1][1].append(row)
    if not any(body or re.search(r"\s:\s|:$", head) for head, body in entries) and name != "See Also":
        return None
    listed = []
    for head, body in entries:
        title, _, rest = head.partition(" : ") if " : " in head else head.partition(": ")
        if name in ("See Also", "Methods"):
            text = parts_of([rest, *_dedent(body)] if rest else body)
            listed.append(_entry(_inline(title).strip("`").rstrip(" :"), "", text))
        else:
            listed.append(_entry(title.rstrip(" :"), rest, parts_of(body)))
    return listed


_GOOGLE_ENTRY = re.compile(r"(\*{0,2}[\w.\[\], |]+?)\s*(?:\(((?:[^()]|\([^()]*\))*)\))?\s*:(?:\s+(.*)|$)")


def _google_list(name, rows):
    """`x (int): Text` for each entry, with more of the text further to the right."""
    entries = []
    for row in _dedent(rows):
        match = _GOOGLE_ENTRY.match(row)
        if match and not row[0].isspace():
            entries.append((match[1], match[2] or "", [match[3] or ""]))
        elif not entries:
            return None
        else:
            entries[-1][2].append(row)
    return [_entry(title, type, parts_of([text[0], *_dedent(text[1:])])) for title, type, text in entries]


def _section(name, style, rows):
    listed = None
    if name in LISTS:
        listed = _numpy_list(name, rows) if style == "numpy" else _google_list(name, rows)
    return {"name": name, "parts": [{"list": listed}] if listed else parts_of(rows)}


# --------------------------------------------------------------------------
# Objects


def _name(obj):
    owner = getattr(obj, "__self__", None)
    if inspect.ismethod(obj) and owner is not None:
        # Modules such as `random` have functions that belong to an object behind them.
        if getattr(sys.modules.get(obj.__module__), obj.__name__, None) == obj:
            return obj.__name__
        return f"{(owner if isinstance(owner, type) else type(owner)).__qualname__}.{obj.__name__}"
    obj = getattr(obj, "fget", None) or obj
    for attribute in ("__qualname__", "__name__", "name"):
        name = getattr(obj, attribute, None)
        if isinstance(name, str):
            return name.rpartition("<locals>.")[2]
    return type(obj).__name__


def _module(obj, name):
    """The shortest module that has the object, which is where readers import it from."""
    home = getattr(obj, "__module__", None) or getattr(getattr(obj, "__objclass__", None), "__module__", None)
    if not isinstance(home, str):
        return "builtins" if inspect.isbuiltin(obj) else ""
    whole = home.split(".")
    for end in range(1, len(whole)):
        path = ".".join(whole[:end])
        found = sys.modules.get(path)
        for part in name.split("."):
            found = getattr(found, part, None)
        if found is not None and getattr(found, "__func__", found) is getattr(obj, "__func__", obj):
            return path
    # Other modules aren't for readers.
    private = next((i for i, part in enumerate(whole) if i and part.startswith("_")), None)
    return ".".join(whole[:private])


def _kind(obj, name):
    if inspect.ismodule(obj):
        return "module"
    if inspect.isclass(obj):
        kind = "class"
    elif inspect.isdatadescriptor(obj):
        return "attribute"
    elif inspect.isroutine(obj) or isinstance(getattr(obj, "__name__", None), str):
        kind = "method" if "." in name else "function"
    else:
        kind = "object"
    home = _module(obj, name)
    if home == "builtins":
        return f"built-in {kind}"
    return kind if home in ("", "__main__") else f"{kind} in {home}"


def _pieces(text):
    """Split what is between parentheses at its commas."""
    pieces, depth, quote = [""], 0, ""
    for letter in text:
        if quote:
            quote = "" if letter == quote else quote
        elif letter in "'\"":
            quote = letter
        depth += (letter in "([{") - (letter in ")]}") if not quote else 0
        if letter == "," and not depth and not quote:
            pieces.append("")
        else:
            pieces[-1] += letter
    return [piece.strip() for piece in pieces]


def _call(obj, name):
    """How to call a function or class, or "" if Python can't tell."""
    options = {}
    if sys.version_info >= (3, 14):
        # Some types only have a name while the package is checked.
        import annotationlib

        options["annotation_format"] = annotationlib.Format.STRING
    try:
        signature = runtime._signature(obj, **options)
        text = str(signature)
        if options:
            text = signature.format(quote_annotation_strings=False)
        if len(name + text) > TYPED_CALL:
            parameters = [each.replace(annotation=each.empty) for each in signature.parameters.values()]
            text = str(signature.replace(parameters=parameters, return_annotation=signature.empty))
    except Exception:  # noqa: BLE001 - there are many ways not to have one
        return ""
    text = re.sub(r" at 0x[0-9a-f]+", "", text)
    if len(name + text) <= LINE:
        return name + text

    end = text.rindex(")")
    lines = [name + "("]
    margin = " " * min(len(lines[0]), 8)
    for piece in _pieces(text[1:end]):
        if len(lines[-1]) + len(piece) > LINE and lines[-1].strip() and not lines[-1].endswith("("):
            lines.append(margin)
        lines[-1] += piece + ", "
    return "\n".join(line.rstrip() for line in lines)[:-1] + text[end:]


def _doc(obj):
    doc = inspect.getdoc(obj) or ""
    if inspect.isclass(obj) and not doc:
        doc = inspect.getdoc(obj.__init__) if obj.__init__ is not object.__init__ else ""
    return (doc or "").expandtabs().strip("\n")


def _take_calls(doc, name):
    """Take the lines off the start of a docstring that say how to call the function."""
    first, _, rest = doc.partition("\n\n")
    if not re.match(rf"(?:\w+\s*=\s*)?(?:[\w.]+\.)?{re.escape(name.rpartition('.')[2])}\(", first):
        return "", doc
    # Others go on with the text right away.
    rows = first.splitlines()
    calls = [row for row in rows if re.search(r"\w\(", row) or row[:1].isspace()]
    return "\n".join(calls), "\n".join(rows[len(calls) :]) + "\n\n" + rest


def _sentence(obj, name):
    """What an object is for, in a sentence."""
    _, doc = _take_calls(_doc(obj), name)
    part = next((each["text"] for each in parts_of(_split(doc)[0][:12]) if "text" in each), "")
    return re.split(r"(?<=[.!?])\s", part, maxsplit=1)[0]


def _list_of(members):
    return [
        _entry(name, "", [{"text": sentence}] if (sentence := _sentence(value, name)) else [])
        for name, value in members
    ]


def _members(obj):
    """The public names of a class or module, with their values."""
    for name in sorted(getattr(obj, "__all__", None) or dir(obj), key=str.lower):
        if name.startswith("_"):
            continue
        try:
            yield name, getattr(obj, name)
        except Exception:  # noqa: BLE001 - some only say that they are gone
            pass


def _contents(obj):
    """What a class or a module consists of."""
    members = list(_members(obj))
    if inspect.isclass(obj):
        return [("Methods", [(name, value) for name, value in members if inspect.isroutine(value)])]
    if not hasattr(obj, "__all__"):
        top = obj.__name__.partition(".")[0]
        members = [each for each in members if str(getattr(each[1], "__module__", "")).partition(".")[0].lstrip("_") == top.lstrip("_")]
    return [
        ("Functions", [each for each in members if callable(each[1]) and not inspect.isclass(each[1])]),
        ("Classes", [each for each in members if inspect.isclass(each[1])]),
    ]


def _target(obj):
    """What to show for a value: itself if it has documentation of its own, or its class."""
    has_own = (
        inspect.ismodule(obj)
        or inspect.isclass(obj)
        or inspect.isroutine(obj)
        or inspect.isdatadescriptor(obj)
        # Such as the distributions of scipy
        or bool(getattr(obj, "__dict__", {}).get("__doc__"))
    )
    if has_own or (callable(obj) and isinstance(getattr(obj, "__name__", None), str)):
        return obj
    return type(obj)


def read(obj):
    """The sections of an object's documentation, or None if there are none.

    A name such as "statistics.mean" stands for the object. Python has text about
    other words, such as "if".
    """
    if isinstance(obj, str):
        obj = pydoc.locate(obj)
        if obj is None:
            return None
    obj = _target(obj)
    is_module = inspect.ismodule(obj)
    name = obj.__name__ if is_module else _name(obj)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        doc = _doc(obj)
        call = _call(obj, name) if callable(obj) else ""
        calls, rest = ("", doc) if is_module else _take_calls(doc, name)
        call = call or calls
        intro, found = _split(rest)
        sections = [_section(*each) for each in found]
        contents = []
        if is_module or inspect.isclass(obj):
            names = [each["name"] for each in sections]
            contents = [
                {"name": title, "parts": [{"list": _list_of(members)}]}
                for title, members in _contents(obj)
                if members and title not in names
            ]

    about = parts_of(intro)
    details = []
    if sum(len(str(part)) for part in about) > DESCRIPTION:
        about, details = about[:1], about[1:]
    shown = [
        {"name": "Description", "parts": about},
        {"name": "Usage", "parts": [{"code": call}] if call else []},
        {"name": "Details", "parts": details},
        *sections,
        *contents,
    ]
    # Whatever tells how to call something comes before the other details.
    first = ("Description", "Usage", "Parameters", "Other Parameters")
    shown.sort(key=lambda each: first.index(each["name"]) if each["name"] in first else len(first))
    shown = [each for each in shown if each["parts"]]
    return {"title": name, "source": _kind(obj, name), "sections": shown} if shown else None
