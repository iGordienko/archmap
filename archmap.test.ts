// Author: Igor Gordienko
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyDocs, check, chain, docTable, importsBetween, loadModel, measure, ownership, parseModel, requiredDirs, toHtml } from "./archmap";

const tiny = `
model: 1
system: { id: s, name: S, what: "a system" }
layers:
  - { id: low, name: Low, rank: 1, what: "x" }
  - { id: high, name: High, rank: 2, what: "x" }
elements:
  - { id: app.a, kind: codebase, what: "an app", code: ["apps/a/"] }
  - { id: a.one, kind: component, in: app.a, layer: high, what: "one", code: ["apps/a/src/one/"] }
  - { id: a.two, kind: component, in: app.a, layer: low, what: "two", code: ["apps/a/src/two/", "apps/a/src/main.ts"] }
  - { id: pkg.p, kind: codebase, what: "a package", code: ["packages/p/"] }
relations:
  - [a.one, a.two, "uses"]
`;

test("ownership takes the longest claimed prefix, and an exact file over any directory", () => {
  const { model, problems } = parseModel(tiny);
  expect(problems).toEqual([]);
  const owner = ownership(model);
  expect(owner("apps/a/src/one/x.ts")).toBe("a.one");
  expect(owner("apps/a/src/main.ts")).toBe("a.two");
  expect(owner("apps/a/README.md")).toBe("app.a");
  expect(owner("tools/x.sh")).toBeUndefined();
  expect(chain(model, "a.one")).toEqual(["a.one", "app.a", "s"]);
});

test("the model's own mistakes are named: a split label, an unknown end, a component without a layer", () => {
  const broken = tiny.replace(`[a.one, a.two, "uses"]`, `[a.one, a.two, uses, and more]\n  - [a.one, ghost, "x"]`)
    .replace("layer: low, ", "");
  const { problems } = parseModel(broken);
  expect(problems.some((p) => p.includes("three strings"))).toBe(true);
  expect(problems.some((p) => p.includes("ghost does not exist"))).toBe(true);
  expect(problems.some((p) => p.includes("a.two: a component names its layer"))).toBe(true);
});

const scratch = mkdtempSync(join(tmpdir(), "archmap-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

test("imports resolve through relative paths, package exports and bundler queries; outside modules and generated types are no edge", () => {
  const files: Record<string, string> = {
    "packages/p/package.json": JSON.stringify({ name: "@x/p", exports: { ".": "./src/index.ts", "./sub": { bun: "./src/sub.ts" } } }),
    "packages/p/src/index.ts": "export const i = 1;\n",
    "packages/p/src/sub.ts": "export const s = 1;\n",
    "apps/a/src/main.ts": "export const m = 1;\n",
    "apps/a/src/two/b.ts": "export const b = 1;\n",
    "apps/a/src/one/a.ts": [
      `import { b } from "../two/b";`,
      `import type { b as c } from "../two/b.js";`,
      `import { s } from "@x/p/sub";`,
      `import "@x/p";`,
      `import raw from "../main.ts?raw";`,
      `import { readFileSync } from "node:fs";`,
      `import type { PageData } from "./$types";`,
      `const lazy = () => import("../two/b");`,
      `import { gone } from "./missing";`,
    ].join("\n"),
    "apps/a/src/one/a.test.ts": `import { b } from "../two/b";\n`,
  };
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(scratch, f, ".."), { recursive: true });
    writeFileSync(join(scratch, f), text);
  }
  const { model } = parseModel(tiny);
  const facts = measure(scratch, model, Object.keys(files));
  expect(Object.fromEntries(facts.edges)).toEqual({ "a.one\ta.two": 4, "a.one\tpkg.p": 2 });
  expect(facts.unresolved).toBe(1); // ./missing
  expect(facts.size.get("a.one")).toEqual({ files: 1, lines: 9, tests: 1, other: 0 });
  expect(importsBetween(model, facts, "app.a", "pkg.p")).toBe(2);
  expect(importsBetween(model, facts, "a.two", "a.one")).toBe(0);
});

test("the tree section of a model decides which directories must be named and which import prefixes are aliases", () => {
  const tracked = ["apps/a/src/one/x.ts", "apps/a/src/lib/y.ts", "apps/a/src/data/z.json", "apps/a/src/top.ts", "packages/p/README.md"];
  // A directory counts only when a matching file sits below it; a file directly under the root and an excepted directory do not.
  expect(requiredDirs(tracked, [{ under: "apps/a/src/", except: ["apps/a/src/lib/"], match: "\\.ts$" }, { under: "packages/" }]))
    .toEqual(["apps/a/src/one/", "packages/p/"]);
  const withAlias = tiny.replace("elements:", `tree:\n  aliases: { "~a": "apps/a/src" }\nelements:`);
  const { model, problems } = parseModel(withAlias);
  expect(problems).toEqual([]);
  const files: Record<string, string> = { "apps/a/src/two/b.ts": "export const b = 1;\n", "apps/a/src/one/c.ts": `import { b } from "~a/two/b";\n`, "apps/a/src/one/notes.md": "x\n" };
  const dir = join(scratch, "alias");
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), text); }
  const facts = measure(dir, model, Object.keys(files));
  expect(Object.fromEntries(facts.edges)).toEqual({ "a.one\ta.two": 1 });
  expect(facts.size.get("a.one")).toEqual({ files: 1, lines: 2, tests: 0, other: 1 });
});

test("generated tables come from the model, split by layer when asked, and a missing marker is named", () => {
  const withDocs = tiny.replace("elements:", [
    "docs:",
    "  - file: MAP.md",
    "    tables:",
    "      - { name: comps, kind: component, in: app.a, strip: apps/a/src/, layers: [high, low], columns: [Dir, Purpose] }",
    "      - { name: absent, columns: [A, B] }",
    "views:",
    "  - { id: inside, in: app.a, name: { en: Inside, ru: Внутри } }",
    "elements:",
  ].join("\n"));
  const { model, problems } = parseModel(withDocs);
  expect(problems).toEqual([]);
  expect(docTable(model, model.docs[0].tables[0])).toBe([
    "### High", "", "| Dir | Purpose |", "|---|---|", "| `one/` | one |", "",
    "### Low", "", "| Dir | Purpose |", "|---|---|", "| `two/`, `main.ts` | two |",
  ].join("\n"));
  const doc = "# Map\n<!-- archmap:comps generated -->\nstale\n<!-- /archmap:comps -->\n";
  const applied = applyDocs(doc, model, model.docs[0]);
  expect(applied.missing).toEqual(["absent"]);
  expect(applied.text).toContain("| `one/` | one |\n\n### Low");
  expect(applied.text).not.toContain("stale");
  const bad = parseModel(withDocs.replace("in: app.a, name", "in: ghost, name").replace("[high, low]", "[high, nowhere]"));
  expect(bad.problems).toContain("view inside: in ghost does not exist");
  expect(bad.problems).toContain("MAP.md table comps: layer nowhere is not declared");
});

test("the page embeds escaped data inline", () => {
  const inline = toHtml({ elements: [], note: "</script>" });
  expect(inline.includes('<script type="application/json" id="archmap-data">{"elements":[],"note":"\\u003c/script>"}</script>')).toBe(true);
});

test("containment cycles produce a diagnostic", () => {
  expect(parseModel(tiny.replace("in: app.a", "in: a.one")).problems.join()).toContain("cyclic containment");
});

test("dollar replacement tokens in labels survive embedding", () => {
  const note = "$& $' $$ </script>";
  const html = toHtml({ note });
  const json = html.split('id="archmap-data">')[1].split("</script>")[0];
  expect(JSON.parse(json).note).toBe(note);
});

test("a declared dependency has to survive a refactor", () => {
  const { model } = parseModel(tiny);
  const files = ["apps/a/src/one/main.ts", "apps/a/src/two/b.ts", "packages/p/index.ts", "apps/a/src/main.ts"];
  const dir = join(scratch, "refactor");
  for (const f of files) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), "export {};");
  }
  const drift = () => check(dir, model, measure(dir, model, files)).problems;
  expect(drift().join()).toContain("no import backs");
  writeFileSync(join(dir, files[0]), 'import "../two/b";');
  expect(drift()).toEqual([]);
});
