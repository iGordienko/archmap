# ArchMap

**The architecture diagram that fails CI when it stops being true.**

![A refactor drops an import, the map notices and the check exits with 1](assets/demo.gif)

Every team has a beautiful architecture diagram. It was accurate for about a week.

ArchMap keeps yours honest. You describe the system in one small YAML file, ArchMap measures the real imports in your Git tree, and `check` turns red the moment the two disagree.

The same map answers the question your coding agent should ask before it edits anything: **what breaks if I touch this?**

## Try it in 30 seconds

You need [Bun](https://bun.sh) 1.4+ and Git. No account, no server, no API key.

```sh
git clone https://github.com/iGordienko/archmap && cd archmap
bun archmap.ts check
bun archmap.ts impact stock
bun archmap.ts html --out map.html   # open it, it works offline
```

Now break it: delete the `../stock` import in `example/counter/index.ts` and run `check` again.

## Ask before you edit

```console
$ bun archmap.ts impact stock
stock: Checks availability
imported by 1 elements:
  counter (1 imports): Quotes an available bicycle
runtime callers:
  counter: Checks a bicycle
scenarios that pass through it:
  quote: Get a quote
```

A few lines instead of a dozen opened files, and it names the **user scenario** at stake along with the modules.

### Give it to your coding agent

Paste this into `CLAUDE.md` or `AGENTS.md`:

```md
Before editing a file run `bunx github:iGordienko/archmap where <path>`.
Before changing a component run `bunx github:iGordienko/archmap impact <id>`.
After moving code run `bunx github:iGordienko/archmap check` and fix what it reports.
```

### Give it to CI

```yaml
- uses: actions/checkout@v4
- uses: oven-sh/setup-bun@v2
- run: bunx github:iGordienko/archmap check
```

## See it

One self-contained HTML file. Zoom from the whole system down to a component, or walk a user scenario step by step.

![Stepping through the "Get a quote" scenario](assets/map.png)

## Map your own repository

Put an `archmap.yaml` in the root. Two components and one relation are enough to start:

```yaml
model: 1
system: { id: shop, name: My shop, what: Sells things }
layers:
  - { id: ui, name: UI, rank: 2, what: Talks to people }
  - { id: core, name: Core, rank: 1, what: Knows the rules }
elements:
  - { id: app, kind: codebase, name: App, what: The application, code: [src/] }
  - { id: web, kind: component, in: app, layer: ui, what: Pages, code: [src/web/] }
  - { id: cart, kind: component, in: app, layer: core, what: Cart rules, code: [src/cart/] }
relations:
  - [web, cart, Adds an item]
```

- **Relations are promises.** `web → cart` needs a real import behind it, or `check` fails.
- **Layers have a direction.** An import from a lower rank up to a higher one is reported as debt.
- **Nothing hides.** Add `tree.coverage` and a new directory without an owner fails the check.
- **Scenarios are first class.** Describe a user journey in `flows`, then `impact` tells you which ones a change touches.

The full example is in [archmap.yaml](archmap.yaml).

## Commands

| Command | What you get |
| --- | --- |
| `check` | Exit 1 when the model and the code disagree |
| `where <path>` | Who owns this file, and its neighbours |
| `impact <id>` | Importers, runtime callers and scenarios at stake |
| `brief [id]` | The whole system as a compact index, or one component |
| `html` | The interactive offline map |
| `mermaid`, `likec4`, `json` | Take the model elsewhere |

Use `--root <repository>` and `--model <path>` to point it somewhere else.

## How it compares

[dependency-cruiser](https://github.com/sverweij/dependency-cruiser) checks rules over imports, in far more depth than ArchMap. [LikeC4](https://github.com/likec4/likec4) draws beautiful models. ArchMap lives between them: a small model **tied to** measured imports, with answers short enough for an agent's context. It exports to LikeC4, so you can use both.

## Honest limits

This is an early preview for **JavaScript, TypeScript and Svelte**, on Linux so far. Imports are found by syntax patterns: computed paths, complex workspace exports and code inside comments can add or hide an edge. It sees direct dependencies and does not prove that a feature works. Run it on code you trust, and look through a map before publishing it, because it contains your paths and descriptions.

## Help shape it

Tried it on a real repository? [Tell me what it got wrong](https://github.com/iGordienko/archmap/issues). Missed imports and languages you need are the most useful reports.

If your diagrams have ever lied to you, a ⭐ helps others find this.

Apache-2.0 · by [Igor Gordienko](https://github.com/iGordienko)
