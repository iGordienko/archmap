# ArchMap

**Which features depend on the code I am about to change?**

ArchMap connects a small YAML model to imports in a Git working tree.
Ask about a path, check a declared dependency in CI, or open a standalone
interactive diagram. The CLI runs locally with Bun and Git, without a server,
an API key or a package install.

## Try it on a bicycle rental shop

Use Bun 1.4 and Git on Linux. From a Git checkout of this project run:

```sh
bun test ./archmap.test.ts
bun archmap.ts check
bun archmap.ts where example/stock/index.ts
bun archmap.ts impact stock
bun archmap.ts html --out map.html
```

Starting from a source ZIP? Extract into a fresh directory, enter the directory
containing this README and run `git init` and `git add .` first. A commit is optional.

Open **map.html** offline. Select **Shop**, then **Stock**. You can trace
the incoming import from Counter and the scenario **Get a quote**.
In a disposable copy, remove the import of `../stock` in the counter
and run `check` again. The declared link has lost its supporting import.
The command exits with status 1. This is a useful check even when a refactor
still passes its own tests.

## Bring a repository

Start with the included `archmap.yaml` in the target Git root. Replace the shop
with one codebase, two components and a relationship worth checking. Run
`bun /path/to/archmap.ts check --root /path/to/repository`.
Use `--model <relative-path>` for another model in that repository.

* Paths in `code` are relative to the repository. End directories with a slash.
  Exact files win, followed by the longest matching directory.
* Components belong to a codebase via `in`. Lower layer ranks are foundations.
  Imports from a lower rank to a higher one are reported as debt.
* Declare runtime calls explicitly. A relation between code elements requires
  a measured import in the given direction. Flow steps can also follow
  containment or a dependency in reverse.
* Use `tree.coverage` to flag new directories that lack an owner.
  Inspect unresolved imports before relying on a graph.

## Interfaces

| Command | Result |
| --- | --- |
| `brief [id]` | Compact index or a single component |
| `where <path>` | Owner, parents, neighbours |
| `impact <id>` | Direct importers, declared runtime callers and scenarios |
| `check` | Fails on structural drift. Debt and unresolved imports are advisory. |
| `json`, `html` | Measured graph or interactive offline map |
| `mermaid`, `likec4` | Runtime flowchart or architecture DSL |

For programmatic use, import `loadModel`, `measure`, `check` and `impact`
from `./archmap.ts`. Importing the module does not run the CLI.

## Scope and trust

This preview uses syntactic import patterns for JS, TS and Svelte. Computed
paths, complex workspace exports, comments and generated code can cause
missing or spurious edges. The results describe direct dependencies.
They cannot prove that a feature works. Use only trusted checkouts and models.
Reports can contain paths, descriptions, relationships and business scenarios.
Review them before sharing. The renderer makes no external requests.
