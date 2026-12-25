# Pyodide Extension for Quarto HTML Documents <picture><source media="(prefers-color-scheme: dark)" srcset="docs/pyodide-animated-logo-dark.svg"><img src="docs/pyodide-animated-logo.svg" align ="right" alt="" width ="150"/></picture>

> [!IMPORTANT]
>
> Looking for the official Quarto WebAssembly backend? Check out [`quarto-live`](https://github.com/r-wasm/quarto-live)!

This community developed Quarto extension enables the [Pyodide](https://pyodide.org/en/stable/) code cell within various [Quarto](https://quarto.org/) formats, including [HTML](https://quarto.org/docs/output-formats/html-basics.html), [RevealJS](https://quarto.org/docs/presentations/revealjs/), [Websites](https://quarto.org/docs/websites/), [Blogs](https://quarto.org/docs/websites/website-blog.html), and [Books](https://quarto.org/docs/books). 

[![Watch the quarto-pyodide trailer on YouTube. The source of a Python cell sits beside the cell and the histogram it drew.](docs/quarto-pyodide-trailer.jpg)](https://youtu.be/YZxcUPvTA2w)

Try a live example of the extension [here](https://quarto.thecoatlessprofessor.com/pyodide/examples/readme)!

Interested in an R version? Take a look at [`quarto-webr`](https://github.com/coatless/quarto-webr)!

> [!NOTE]
> Please note that the `{quarto-pyodide}` Quarto extension is a community-driven initiative and is **not** affiliated with Posit, Quarto, or the main [Pyodide](https://pyodide.org/en/stable/) project. Its evolution and maintenance stem solely from the collective efforts of community members.

## Installation 

To use this extension in a [Quarto project](https://quarto.org/docs/projects/quarto-projects.html), install it from within the project's working directory by typing into **Terminal**:

``` bash
quarto add coatless-quarto/pyodide
```

After the installation process is finished, the extension will be readily available for Quarto documents within the designated working directory. Please note that if you are working on projects located in different directories, you will need to repeat this installation step for each of those directories.

## Usage

For each document, place the `pyodide` filter in the document's header. `engine: markdown` stops Quarto from starting Jupyter to render the page, since the Python cells run in the reader's browser:

```yaml
engine: markdown
filters:
  - pyodide
```

Then, place the Python code for `Pyodide` in a code block marked with `{pyodide-python}`

````markdown
---
title: Pyodide in Quarto HTML Documents
format: html
engine: markdown
filters:
  - pyodide
---

This is a pyodide-enabled code cell in a Quarto HTML document.

```{pyodide-python}
n = 5
while n > 0:
  print(n)
  n = n - 1

print('Blastoff!')
```
````

The rendered document can be viewed online [here](https://quarto.thecoatlessprofessor.com/pyodide/examples/readme).

Python runs in a Web Worker, so the page keeps scrolling and responding while Pyodide loads and while a cell runs. Each cell has Run and Stop buttons and shows tables, figures and interactive altair, plotly and bokeh charts. Editors follow Quarto's dark mode. Cells can also be [exercises](https://quarto.thecoatlessprofessor.com/pyodide/qpyodide-exercises.html) with hints, a solution and a button that checks the answer. The [cell options](https://quarto.thecoatlessprofessor.com/pyodide/qpyodide-cell-options.html) and [document options](https://quarto.thecoatlessprofessor.com/pyodide/qpyodide-document-options.html) pages list what you can configure.

For help setting up other use cases, please see our [Templates](https://quarto.thecoatlessprofessor.com/pyodide/qpyodide-deployment-templates.html) collection.

## Help

To report a bug, please [add an issue](https://github.com/coatless-quarto/pyodide/issues/new) to the repository's [bug tracker](https://github.com/coatless-quarto/pyodide/issues).

Want to contribute a feature? Please open an issue ticket to discuss the feature before sending a pull request. 

## Acknowledgements

Please see our [acknowledgements page](https://quarto.thecoatlessprofessor.com/pyodide/qpyodide-acknowledgements.html).

## Learn more

- [Documentation](https://quarto.thecoatlessprofessor.com/pyodide/)
- [Release notes](https://quarto.thecoatlessprofessor.com/pyodide/qpyodide-release-notes.html)
- [Blog posts](https://blog.thecoatlessprofessor.com/projects/pyodide/)
- Discuss on [Mastodon](https://mastodon.social/@coatless/111958702955272559)
- [Proof-of-concept video](https://www.youtube.com/watch?v=PZx9d21HnTo)

## License

pyodide is licensed under AGPL-3.0-or-later with an exception: what you write and render with pyodide stays yours, along with the output, under any terms you like. See [LICENSE](LICENSE) and [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md).
