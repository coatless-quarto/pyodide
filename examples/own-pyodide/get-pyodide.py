"""Put Pyodide and a few packages next to the page. Quarto runs this before it renders.

Install pyodidarian first: python -m pip install pyodidarian
"""
import pathlib
import shutil
import subprocess
import sys
import tempfile

# The packages that cells can import. pyodide-http lets requests read from the web.
PACKAGES = ["cowsay", "pyodide-http"]
# The release that quarto-pyodide would load by itself
VERSION = "314.0.8"

# quarto-pyodide looks for a folder with this name in `base-url`.
target = pathlib.Path(__file__).parent / "pyodide" / "full"


def pyodidarian(folder, *command):
    subprocess.run([sys.executable, "-m", "pyodidarian", *command], cwd=folder, check=True)


# Delete the folder to get another one after a change above.
if not target.exists():
    with tempfile.TemporaryDirectory() as folder:
        collection = pathlib.Path(folder) / "collection"
        pyodidarian(folder, "catalog", str(collection), "--template", "minimal")
        pyodidarian(collection, "settings-set", f"pyodide.version={VERSION}")
        pyodidarian(collection, "acquire-package", *PACKAGES)
        pyodidarian(collection, "bind", "--offline")
        shutil.copytree(collection / "_site" / "pyodide" / VERSION, target)
