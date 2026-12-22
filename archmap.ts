#!/usr/bin/env bun
// Author: Igor Gordienko
// Keep runtime relationships explicit. Recompute code dependencies from the checkout on every invocation.
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

export const KINDS = ["person", "external", "client", "process", "store", "node", "codebase", "component"] as const;
export type Kind = (typeof KINDS)[number];

export interface Element {
  id: string;
  kind: Kind;
  name?: string;
  what: string;
  in?: string;
  layer?: string;
  tech?: string;
  runs?: string;
  entry?: string;
  hosts?: string[];
  code?: string[];
  open?: string[];
  cites?: string[];
  docs?: string[];
}
export interface Relation { from: string; to: string; label: string }
export interface Flow { id: string; name: string; steps: Relation[] }
export interface Layer { id: string; name: string; rank: number; what: string }
/** Every directory directly below `under` that holds a file matching `match` (a regular expression; any file when absent) must be owned by an element. */
export interface Coverage { under: string; except?: string[]; match?: string }
/** A drill-down tab of the map: the components inside one codebase. `name` is one string or one per interface language. */
export interface DrillView { id: string; in: string; name: string | Record<string, string> }
/** A table generated between `<!-- archmap:<name> -->` and `<!-- /archmap:<name> -->`: one row per element of `kind` and/or `in`, in model order. */
export interface DocTable { name: string; kind?: Kind; in?: string; strip?: string; layers?: string[]; columns: [string, string] }
export interface DocFile { file: string; tables: DocTable[] }
export interface Model {
  system: { id: string; name: string; what: string };
  layers: Layer[];
  elements: Element[];
  relations: Relation[];
  flows: Flow[];
  tree: { coverage: Coverage[]; aliases: Record<string, string> };
  views: DrillView[];
  docs: DocFile[];
}

export const MODEL_PATH = "archmap.yaml";

/** Files that count as code for ownership and size. */
const CODE = /\.(ts|svelte|py|js|mjs|sh|css|rs|swift|kt)$/;
/** Files whose imports are read. */
const SOURCE = /\.(ts|svelte|js|mjs)$/;
const TEST = /\.(test|e2e|spec)\.[a-z]+$|(^|\/)(__fixtures__|fixtures|e2e)\//;

function asRelation(raw: unknown, where: string, problems: string[]): Relation | null {
  if (!Array.isArray(raw) || raw.length !== 3 || !raw.every((x) => typeof x === "string")) {
    problems.push(`${where}: a relation is [from, to, label] (three strings); got ${JSON.stringify(raw)} (a comma in an unquoted label splits it)`);
    return null;
  }
  return { from: raw[0], to: raw[1], label: raw[2] };
}

/** Parses the model and checks its own consistency (ids, kinds, parents, layers, references). File-system facts are checked by `check`. */
export function parseModel(text: string): { model: Model; problems: string[] } {
  const raw = Bun.YAML.parse(text) as Record<string, unknown>;
  const problems: string[] = [];
  const layers = (raw.layers as Layer[]) ?? [];
  const elements = ((raw.elements as Element[]) ?? []).map((e) => ({ ...e, code: e.code?.map(String), hosts: e.hosts?.map(String) }));
  const relations = ((raw.relations as unknown[]) ?? []).map((r, i) => asRelation(r, `relations[${i}]`, problems)).filter((r): r is Relation => !!r);
  const flows = ((raw.flows as { id: string; name: string; steps: unknown[] }[]) ?? []).map((f) => ({
    id: f.id,
    name: f.name,
    steps: (f.steps ?? []).map((s, i) => asRelation(s, `flow ${f.id} step ${i + 1}`, problems)).filter((r): r is Relation => !!r),
  }));
  const tree = (raw.tree as Partial<Model["tree"]>) ?? {};
  const model: Model = {
    system: raw.system as Model["system"], layers, elements, relations, flows,
    tree: { coverage: tree.coverage ?? [], aliases: tree.aliases ?? {} },
    views: (raw.views as DrillView[]) ?? [],
    docs: (raw.docs as DocFile[]) ?? [],
  };
  if (!model.system?.id) problems.push("system: needs id, name, what");
  for (const c of model.tree.coverage) {
    if (!c.under?.endsWith("/")) problems.push(`tree.coverage ${JSON.stringify(c)}: under is a directory ending in /`);
    if (c.match) try { new RegExp(c.match); } catch { problems.push(`tree.coverage ${c.under}: match ${c.match} is not a regular expression`); }
  }
  const ids = new Map<string, Element>();
  for (const e of elements) {
    if (e.id === model.system?.id) problems.push("Element id conflicts with the system id");
  }
  for (const e of elements) {
    if (!e.id || !/^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)*$/.test(e.id)) problems.push(`element id ${JSON.stringify(e.id)}: lower-case dotted words`);
    if (ids.has(e.id)) problems.push(`element ${e.id}: defined twice`);
    ids.set(e.id, e);
    if (!KINDS.includes(e.kind)) problems.push(`${e.id}: kind ${e.kind} is not one of ${KINDS.join(", ")}`);
    if (!e.what || typeof e.what !== "string") problems.push(`${e.id}: needs what (one line)`);
    else if (e.what.includes("\n")) problems.push(`${e.id}: what is one line`);
  }
  const layerIds = new Set(layers.map((l) => l.id));
  for (const e of elements) {
    if (e.in && !ids.has(e.in)) problems.push(`${e.id}: in ${e.in} does not exist`);
    if (e.kind === "component" && !e.in) problems.push(`${e.id}: a component names its codebase (in)`);
    if (e.layer && !layerIds.has(e.layer)) problems.push(`${e.id}: layer ${e.layer} is not declared`);
    if (e.kind === "component" && !e.layer) problems.push(`${e.id}: a component names its layer`);
    if (e.runs && ids.get(e.runs)?.kind !== "codebase") problems.push(`${e.id}: runs ${e.runs} is not a codebase`);
    for (const h of e.hosts ?? []) if (!ids.has(h)) problems.push(`${e.id}: hosts ${h} that does not exist`);
    if ((e.kind === "codebase" || e.kind === "component") && !e.code?.length) problems.push(`${e.id}: a ${e.kind} names its code`);
  }
  for (const e of elements) {
    if (e.in && chain(model, e.in, ids).includes(e.id)) problems.push(e.id + ": cyclic containment");
  }
  const known = (id: string) => ids.has(id) || id === model.system?.id;
  for (const r of relations) for (const end of [r.from, r.to]) if (!known(end)) problems.push(`relation ${r.from} -> ${r.to}: ${end} does not exist`);
  for (const f of flows) for (const s of f.steps) for (const end of [s.from, s.to]) if (!known(end)) problems.push(`flow ${f.id}: ${end} does not exist`);
  for (const v of model.views) if (!ids.has(v.in)) problems.push(`view ${v.id}: in ${v.in} does not exist`);
  for (const d of model.docs) for (const t of d.tables ?? []) {
    if (t.in && !ids.has(t.in)) problems.push(`${d.file} table ${t.name}: in ${t.in} does not exist`);
    for (const l of t.layers ?? []) if (!layerIds.has(l)) problems.push(`${d.file} table ${t.name}: layer ${l} is not declared`);
    if (!Array.isArray(t.columns) || t.columns.length !== 2) problems.push(`${d.file} table ${t.name}: columns are two headings`);
  }
  return { model, problems };
}

export function loadModel(root: string, path = MODEL_PATH): { model: Model; problems: string[] } {
  return parseModel(readFileSync(join(root, path), "utf8"));
}

// ---------------------------------------------------------------- the tree

/** Code files (not tests) and their lines, test files, and owned files that are not code (skills, prompts, data). */
export interface Size { files: number; lines: number; tests: number; other: number }
export interface Facts {
  tracked: string[];
  /** Leaf owner of every code file. */
  ownerOf: (path: string) => string | undefined;
  size: Map<string, Size>;
  /** "from\tto" → number of import statements, between leaf owners. */
  edges: Map<string, number>;
  unresolved: number;
}

export function trackedFiles(root: string): string[] {
  const files = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root });
  if (files.exitCode !== 0) throw new Error("Cannot list tracked files. Check the Git repository root.");
  return files.stdout.toString().split("\0").filter(Boolean);
}

/** Longest-prefix owner: a code entry ending in "/" owns everything below it, any other entry owns exactly that file. */
export function ownership(model: Model): (path: string) => string | undefined {
  const dirs: [string, string][] = [];
  const files = new Map<string, string>();
  for (const e of model.elements) for (const c of e.code ?? []) (c.endsWith("/") ? dirs.push([c, e.id]) : files.set(c, e.id));
  dirs.sort((a, b) => b[0].length - a[0].length);
  return (path) => files.get(path) ?? dirs.find(([d]) => path.startsWith(d))?.[1];
}

const STATIC = /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?[^"'`;]*?\s*from\s+["']([^"']+)["']/g;
const BARE = /(?:^|\n)\s*import\s+["']([^"']+)["']/g;
const DYNAMIC = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

interface Pkg { dir: string; exports: Record<string, string> }

/** The root package.json's `workspaces` as patterns of package.json paths; without it, every tracked package.json below the root. */
function workspacePattern(root: string): RegExp {
  let ws: unknown;
  try { ws = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { workspaces?: unknown }).workspaces; } catch { /* no root package */ }
  const list = Array.isArray(ws) ? ws : (ws as { packages?: unknown })?.packages;
  if (!Array.isArray(list) || !list.length) return /.\/package\.json$/;
  const glob = (g: string) => g.replace(/\/$/, "").split("/").map((p) => (p === "**" ? ".*" : p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]+"))).join("/");
  return new RegExp(`^(?:${list.map((g) => glob(String(g))).join("|")})/package\\.json$`);
}

function packages(root: string, tracked: string[]): Map<string, Pkg> {
  const out = new Map<string, Pkg>();
  const workspace = workspacePattern(root);
  for (const f of tracked) {
    if (!workspace.test(f)) continue;
    try {
      const j = JSON.parse(readFileSync(join(root, f), "utf8")) as { name?: string; exports?: unknown };
      if (!j.name) continue;
      const exp: Record<string, string> = {};
      const raw = j.exports;
      const pick = (v: unknown): string | undefined =>
        typeof v === "string" ? v : v && typeof v === "object" ? pick((v as Record<string, unknown>).bun ?? (v as Record<string, unknown>).import ?? (v as Record<string, unknown>).default) : undefined;
      if (typeof raw === "string") exp["."] = raw;
      else if (raw && typeof raw === "object") for (const [k, v] of Object.entries(raw)) { const p = pick(v); if (p) exp[k] = p; }
      out.set(j.name, { dir: dirname(f), exports: exp });
    } catch { /* a broken package.json is the typecheck's to report, not this map's */ }
  }
  return out;
}

function resolver(tracked: Set<string>, pkgs: Map<string, Pkg>, aliases: Record<string, string>) {
  const tryPath = (p: string): string | undefined => {
    const n = normalize(p);
    for (const c of [n, n.replace(/\.js$/, ".ts"), `${n}.ts`, `${n}.svelte`, `${n}.js`, `${n}/index.ts`, `${n}/index.js`]) if (tracked.has(c)) return c;
    return undefined;
  };
  return (from: string, raw: string): string | undefined | null => {
    if (/(^|\/)\$types$/.test(raw)) return null; // SvelteKit's generated route types: not a file of the tree
    const spec = raw.replace(/\?.*$/, ""); // a bundler query (`?raw`, `?url`) names the same file
    if (spec.startsWith(".")) return tryPath(join(dirname(from), spec));
    for (const [alias, dir] of Object.entries(aliases)) if (spec === alias || spec.startsWith(alias + "/")) return tryPath(join(dir, spec.slice(alias.length)));
    const m = spec.match(/^(@[^/]+\/[^/]+|[^@/][^/]*)(\/.*)?$/);
    const pkg = m && pkgs.get(m[1]);
    if (!pkg) return null; // an outside dependency: not an edge of this map
    const sub = m[2] ? "." + m[2] : ".";
    const target = pkg.exports[sub];
    return target ? tryPath(join(pkg.dir, target)) : tryPath(join(pkg.dir, sub));
  };
}

/** Reads the tree once: who owns each file, sizes, and the import edges between owners. About a second on the whole repository. */
export function measure(root: string, model: Model, tracked = trackedFiles(root)): Facts {
  const ownerOf = ownership(model);
  const set = new Set(tracked);
  const resolve = resolver(set, packages(root, tracked), model.tree.aliases);
  const size = new Map<string, Size>();
  const edges = new Map<string, number>();
  let unresolved = 0;
  for (const f of tracked) {
    const owner = ownerOf(f);
    if (!owner) continue;
    const s = size.get(owner) ?? { files: 0, lines: 0, tests: 0, other: 0 };
    size.set(owner, s);
    if (!CODE.test(f)) { s.other++; continue; }
    let text: string;
    try { text = readFileSync(join(root, f), "utf8"); } catch { continue; } // deleted in the work tree but still tracked
    if (TEST.test(f)) s.tests++;
    else { s.files++; s.lines += text.split("\n").length; }
    if (TEST.test(f) || !SOURCE.test(f)) continue;
    for (const re of [STATIC, BARE, DYNAMIC]) {
      for (const m of text.matchAll(re)) {
        const target = resolve(f, m[1]);
        if (target === null) continue;
        if (target === undefined) { unresolved++; continue; }
        const to = ownerOf(target);
        if (!to || to === owner) continue;
        const key = `${owner}\t${to}`;
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    }
  }
  return { tracked, ownerOf, size, edges, unresolved };
}

// ---------------------------------------------------------------- relations between levels

export function index(model: Model): Map<string, Element> {
  return new Map(model.elements.map((e) => [e.id, e]));
}

/** The element and its parents up to the system. Elements without a parent that live inside the system (clients, processes, stores, code) belong to it. */
export function chain(model: Model, id: string, byId = index(model)): string[] {
  const out: string[] = [];
  for (let at: string | undefined = id; at && !out.includes(at); at = byId.get(at)?.in) out.push(at);
  const top = byId.get(out[out.length - 1]);
  if (top && ["client", "process", "store", "codebase"].includes(top.kind)) out.push(model.system.id);
  return out;
}

/** Import edges lifted to a pair of elements at any level: how many imports go from anything inside `from` to anything inside `to`. */
export function importsBetween(model: Model, facts: Facts, from: string, to: string, byId = index(model)): number {
  let n = 0;
  for (const [key, count] of facts.edges) {
    const [a, b] = key.split("\t");
    const ca = chain(model, a, byId), cb = chain(model, b, byId);
    if (ca.includes(from) && cb.includes(to) && !ca.includes(to) && !cb.includes(from)) n += count;
  }
  return n;
}

/** Whether `inner` runs inside or is code of `outer` (a process runs a codebase; a component is in its codebase). */
function contains(model: Model, outer: string, inner: string, byId: Map<string, Element>): boolean {
  const c = chain(model, inner, byId);
  if (c.includes(outer)) return true;
  const runs = byId.get(outer)?.runs;
  return !!runs && c.includes(runs);
}

// ---------------------------------------------------------------- checks

/** Directories the map must name: every directory directly below a coverage root that holds a matching file (the model's `tree.coverage`). */
export function requiredDirs(tracked: string[], coverage: Coverage[]): string[] {
  const out = new Set<string>();
  for (const c of coverage) {
    const match = c.match ? new RegExp(c.match) : null;
    for (const f of tracked) {
      if (!f.startsWith(c.under) || (match && !match.test(f))) continue;
      const rest = f.slice(c.under.length);
      const cut = rest.indexOf("/");
      if (cut <= 0) continue;
      const dir = c.under + rest.slice(0, cut + 1);
      if (!c.except?.includes(dir)) out.add(dir);
    }
  }
  return [...out].sort();
}

export interface CheckResult { problems: string[]; layerDebt: { from: string; to: string; imports: number }[] }

export function check(root: string, model: Model, facts: Facts, modelProblems: string[] = [], modelPath = MODEL_PATH): CheckResult {
  const problems = [...modelProblems];
  const byId = index(model);
  const tracked = facts.tracked;
  const set = new Set(tracked);
  const claimed = new Map<string, string>();
  for (const e of model.elements) {
    for (const c of e.code ?? []) {
      if (claimed.has(c)) problems.push(`${c} is claimed by ${claimed.get(c)} and ${e.id}`);
      claimed.set(c, e.id);
      const exists = c.endsWith("/") ? tracked.some((f) => f.startsWith(c)) : set.has(c);
      if (!exists) problems.push(`${e.id}: code ${c} has no tracked file (moved or removed? update the model)`);
    }
    for (const p of [e.entry, ...(e.open ?? [])]) if (p && !set.has(p)) problems.push(`${e.id}: ${p} is not a tracked file`);
  }
  for (const d of requiredDirs(tracked, model.tree.coverage)) if (!claimed.has(d)) problems.push(`${d} has no element in ${modelPath} (add a component or codebase with code: ["${d}"])`);
  const codeKinds = new Set(["component", "codebase"]);
  for (const r of model.relations) {
    const a = byId.get(r.from), b = byId.get(r.to);
    if (!a || !b || !codeKinds.has(a.kind) || !codeKinds.has(b.kind)) continue;
    if (!importsBetween(model, facts, r.from, r.to, byId)) problems.push(`relation ${r.from} -> ${r.to} («${r.label}»): no import backs it (gone? remove it or write the runtime road it takes)`);
  }
  const written = new Set(model.relations.flatMap((r) => [`${r.from}\t${r.to}`, `${r.to}\t${r.from}`]));
  for (const f of model.flows) {
    for (const [i, s] of f.steps.entries()) {
      const backed = written.has(`${s.from}\t${s.to}`) || importsBetween(model, facts, s.from, s.to, byId) > 0 || importsBetween(model, facts, s.to, s.from, byId) > 0
        || contains(model, s.from, s.to, byId) || contains(model, s.to, s.from, byId);
      if (!backed) problems.push(`flow ${f.id} step ${i + 1} ${s.from} -> ${s.to}: no relation, import or containment backs it`);
    }
  }
  for (const doc of model.docs) {
    if (!set.has(doc.file)) { problems.push(doc.file + ": document must be tracked"); continue; }
    let text: string;
    try { text = readFileSync(join(root, doc.file), "utf8"); } catch { problems.push(`${doc.file}: named in docs of the model but not readable`); continue; }
    const regenerated = applyDocs(text, model, doc);
    if (regenerated.missing.length) problems.push(`${doc.file}: markers missing for ${regenerated.missing.join(", ")}`);
    else if (regenerated.text !== text) problems.push(`${doc.file} is out of date with the model: refresh the generated tables`);
  }
  return { problems, layerDebt: layerDebt(model, facts, byId) };
}

/** Observed imports against the layer ranks of the model (a layer depends on lower ranks only), between components of one codebase. */
export function layerDebt(model: Model, facts: Facts, byId = index(model)): CheckResult["layerDebt"] {
  const rank = new Map(model.layers.map((l) => [l.id, l.rank]));
  const out: CheckResult["layerDebt"] = [];
  for (const [key, imports] of facts.edges) {
    const [from, to] = key.split("\t");
    const a = byId.get(from), b = byId.get(to);
    if (a?.kind !== "component" || b?.kind !== "component" || a.in !== b.in || !a.layer || !b.layer) continue;
    if ((rank.get(a.layer) ?? 0) < (rank.get(b.layer) ?? 0)) out.push({ from, to, imports });
  }
  return out.sort((x, y) => y.imports - x.imports);
}

// ---------------------------------------------------------------- generated tables

function label(code: string[], base: string): string {
  return code.map((c) => "`" + (base && c.startsWith(base) ? c.slice(base.length) : c) + "`").join(", ");
}

/** One generated table: its rows in model order, split under a `###` heading per layer when the table names layers. */
export function docTable(model: Model, t: DocTable): string {
  const head = [`| ${t.columns[0]} | ${t.columns[1]} |`, "|---|---|"];
  const rows = (layer?: string) => model.elements
    .filter((e) => e.code?.length && (!t.kind || e.kind === t.kind) && (!t.in || e.in === t.in) && (!layer || e.layer === layer))
    .map((e) => `| ${label(e.code!, t.strip ?? "")} | ${e.what} |`);
  if (!t.layers?.length) return [...head, ...rows()].join("\n");
  return t.layers.map((l) => [`### ${model.layers.find((x) => x.id === l)!.name}`, "", ...head, ...rows(l)].join("\n")).join("\n\n");
}

/** Replaces the text between `<!-- archmap:<name> -->` and `<!-- /archmap:<name> -->` with each generated table of one file. */
export function applyDocs(text: string, model: Model, doc: DocFile): { text: string; missing: string[] } {
  const missing: string[] = [];
  let out = text;
  for (const t of doc.tables) {
    const re = new RegExp(`(<!-- archmap:${t.name}[^\\n]*-->\\n)[\\s\\S]*?(\\n<!-- /archmap:${t.name} -->)`);
    if (!re.test(out)) { missing.push(t.name); continue; }
    const body = docTable(model, t);
    out = out.replace(re, (_m, open: string, close: string) => open + body + close);
  }
  return { text: out, missing };
}

// ---------------------------------------------------------------- what agents and the page read

export function sizeOf(model: Model, facts: Facts, id: string, byId = index(model)): Size {
  const total: Size = { files: 0, lines: 0, tests: 0, other: 0 };
  for (const [owner, s] of facts.size) {
    if (!chain(model, owner, byId).includes(id)) continue;
    total.files += s.files; total.lines += s.lines; total.tests += s.tests; total.other += s.other;
  }
  return total;
}

function neighbours(model: Model, facts: Facts, id: string, dir: "out" | "in", byId: Map<string, Element>): [string, number][] {
  const sum = new Map<string, number>();
  for (const [key, n] of facts.edges) {
    const [a, b] = key.split("\t");
    const [self, other] = dir === "out" ? [a, b] : [b, a];
    if (!chain(model, self, byId).includes(id) || chain(model, other, byId).includes(id)) continue;
    sum.set(other, (sum.get(other) ?? 0) + n);
  }
  return [...sum].sort((x, y) => y[1] - x[1]);
}

const kilo = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export function brief(model: Model, facts: Facts, id?: string): string {
  const byId = index(model);
  if (id) return describe(model, facts, id, byId);
  const lines: string[] = [`${model.system.name}: ${model.system.what}`, ""];
  const groups: [string, (e: Element) => boolean][] = [
    ["Context", (e) => e.kind === "person" || e.kind === "external"],
    ["Runtime (processes, clients, stores)", (e) => ["process", "client", "store"].includes(e.kind)],
    ["Deployment", (e) => e.kind === "node"],
    ["Code", (e) => e.kind === "codebase"],
    ...model.layers.map((l): [string, (e: Element) => boolean] => [`Components: ${l.name}`, (e) => e.kind === "component" && e.layer === l.id]),
  ];
  for (const [title, pick] of groups) {
    const els = model.elements.filter(pick);
    if (!els.length) continue;
    lines.push(`## ${title}`);
    for (const e of els) {
      const s = e.code ? sizeOf(model, facts, e.id, byId) : undefined;
      const where = e.code ? ` ${e.code.join(" ")}` : e.entry ? ` ${e.entry}` : "";
      const counted = s ? (s.files ? ` (${s.files} files, ${kilo(s.lines)} lines)` : ` (${s.other} file${s.other === 1 ? "" : "s"}, no code)`) : "";
      lines.push(`${e.id}${where}${counted}: ${e.what}`);
    }
    lines.push("");
  }
  lines.push("Scenarios: " + model.flows.map((f) => `${f.id} (${f.name})`).join("; "));
  return lines.join("\n");
}

function describe(model: Model, facts: Facts, id: string, byId: Map<string, Element>): string {
  const e = byId.get(id);
  if (!e) {
    const near = model.elements.filter((x) => x.id.includes(id)).map((x) => x.id).slice(0, 10);
    return `${id}: no such element${near.length ? `; close: ${near.join(", ")}` : ""}`;
  }
  const out = [`${e.id} (${e.kind}${e.layer ? `, layer ${e.layer}` : ""}${e.in ? `, in ${e.in}` : ""}): ${e.name ? e.name + ". " : ""}${e.what}`];
  if (e.tech) out.push(`tech: ${e.tech}`);
  if (e.code) { const s = sizeOf(model, facts, e.id, byId); out.push(`code: ${e.code.join(" ")} (${s.files} files, ${s.lines} lines, ${s.tests} test files, ${s.other} other files)`); }
  if (e.entry) out.push(`entry: ${e.entry}${e.runs ? ` (runs ${e.runs})` : ""}`);
  if (e.hosts) out.push(`hosts: ${e.hosts.join(", ")}`);
  for (const key of ["open", "cites", "docs"] as const) if (e[key]?.length) out.push(`${key}: ${e[key]!.join(", ")}`);
  const children = model.elements.filter((x) => x.in === id).map((x) => x.id);
  if (children.length) out.push(`contains: ${children.join(", ")}`);
  const fmt = (xs: [string, number][]) => xs.slice(0, 12).map(([x, n]) => `${x} ${n}`).join(", ") + (xs.length > 12 ? `, … ${xs.length - 12} more (impact ${id})` : "");
  const uses = neighbours(model, facts, id, "out", byId), usedBy = neighbours(model, facts, id, "in", byId);
  if (uses.length) out.push(`imports from (count): ${fmt(uses)}`);
  if (usedBy.length) out.push(`imported by (count): ${fmt(usedBy)}`);
  for (const r of model.relations) {
    if (r.from === id) out.push(`-> ${r.to}: ${r.label}`);
    if (r.to === id) out.push(`<- ${r.from}: ${r.label}`);
  }
  const flows = model.flows.filter((f) => f.steps.some((s) => s.from === id || s.to === id)).map((f) => f.id);
  if (flows.length) out.push(`scenarios: ${flows.join(", ")}`);
  return out.join("\n");
}

export function where(model: Model, facts: Facts, path: string): string {
  const clean = path.replace(/^\.\//, "");
  const owner = facts.ownerOf(clean) ?? facts.ownerOf(clean.endsWith("/") ? clean : clean + "/");
  if (!owner) return `${path}: no element owns it (outside apps/, packages/ and the tooling roots, or not tracked)`;
  return [`${path} → ${chain(model, owner).join(" ← ")}`, describe(model, facts, owner, index(model))].join("\n");
}

export function impact(model: Model, facts: Facts, id: string): string {
  const byId = index(model);
  if (!byId.has(id)) return describe(model, facts, id, byId);
  const usedBy = neighbours(model, facts, id, "in", byId);
  const out = [`${id}: ${byId.get(id)!.what}`, `imported by ${usedBy.length} elements:`];
  for (const [x, n] of usedBy) out.push(`  ${x} (${n} imports): ${byId.get(x)?.what ?? ""}`);
  const runtime = model.relations.filter((r) => r.to === id);
  if (runtime.length) out.push("runtime callers:", ...runtime.map((r) => `  ${r.from}: ${r.label}`));
  const flows = model.flows.filter((f) => f.steps.some((s) => s.from === id || s.to === id));
  if (flows.length) out.push("scenarios that pass through it:", ...flows.map((f) => `  ${f.id}: ${f.name}`));
  return out.join("\n");
}

/** The model with its measurements, the data of the map page. */
export function toJson(root: string, model: Model, facts: Facts, source = MODEL_PATH) {
  const byId = index(model);
  const elements = model.elements.map((e) => (e.code ? { ...e, size: sizeOf(model, facts, e.id, byId) } : e));
  const edges = [...facts.edges].map(([k, n]) => { const [a, b] = k.split("\t"); return [a, b, n] as [string, string, number]; });
  const debt = layerDebt(model, facts, byId).map((d) => `${d.from}\t${d.to}`);
  return { format: 1, generated: { source }, system: model.system, layers: model.layers, views: model.views, elements, relations: model.relations, flows: model.flows, edges, layerDebt: debt };
}

const PAGE_DATA = "/*ARCHMAP_DATA*/null";

/** Pass a function so replacement patterns in user content stay literal. */
export function toHtml(data: unknown): string {
  const page = readFileSync(join(import.meta.dir, "view.html"), "utf8");
  return page.replace(PAGE_DATA, () => JSON.stringify(data).replace(/</g, "\\u003c"));
}

const lc4 = (id: string) => id.replace(/[^A-Za-z0-9_]/g, "_");
const q4 = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/** LikeC4 DSL (https://likec4.dev): the same model for its editor, MCP server and static site. Interop only; this file stays the source. */
export function toLikeC4(model: Model): string {
  const byId = index(model);
  const fqn = (id: string) => chain(model, id, byId).reverse().map(lc4).join(".");
  const out = ["// Generated from the architecture model by archmap.ts likec4. Do not edit.", "specification {"];
  for (const k of [...KINDS, "system"]) out.push(`  element ${k}`);
  out.push("}", "model {");
  const emit = (e: { id: string; kind: string; name?: string; what: string; tech?: string }, depth: number, kids: Element[]) => {
    const pad = "  ".repeat(depth);
    out.push(`${pad}${lc4(e.id)} = ${e.kind} ${q4(e.name ?? e.id)} {`, `${pad}  description ${q4(e.what)}`);
    if (e.tech) out.push(`${pad}  technology ${q4(e.tech)}`);
    for (const k of kids) emit(k, depth + 1, model.elements.filter((x) => x.in === k.id));
    out.push(`${pad}}`);
  };
  const top = model.elements.filter((e) => !e.in && e.kind !== "node");
  for (const e of top.filter((e) => e.kind === "person" || e.kind === "external")) emit(e, 1, []);
  emit({ ...model.system, kind: "system" }, 1, top.filter((e) => !["person", "external"].includes(e.kind)));
  for (const r of model.relations) out.push(`  ${fqn(r.from)} -> ${fqn(r.to)} ${q4(r.label)}`);
  out.push("}", "views {", `  view index {`, `    title ${q4(model.system.name + ": context")}`, "    include *", "  }");
  out.push(`  view runtime of ${lc4(model.system.id)} {`, "    include *", "  }");
  for (const f of model.flows) {
    out.push(`  dynamic view ${lc4(f.id)} {`, `    title ${q4(f.name)}`);
    for (const s of f.steps) out.push(`    ${fqn(s.from)} -> ${fqn(s.to)} ${q4(s.label)}`);
    out.push("  }");
  }
  out.push("}");
  return out.join("\n") + "\n";
}

/** Mermaid flowchart of the runtime view (people, clients, processes, stores, externals) with the written relations. */
export function toMermaid(model: Model): string {
  const m = (id: string) => id.replace(/[^A-Za-z0-9_]/g, "_");
  const esc = (s: string) => s.replace(/"/g, "'");
  const runtime = model.elements.filter((e) => ["person", "external", "client", "process", "store"].includes(e.kind));
  const ids = new Set(runtime.map((e) => e.id));
  const shape = (e: Element) => (e.kind === "store" ? `[("${esc(e.name ?? e.id)}")]` : e.kind === "person" ? `(["${esc(e.name ?? e.id)}"])` : `["${esc(e.name ?? e.id)}"]`);
  const out = ["flowchart LR"];
  for (const e of runtime) out.push(`  ${m(e.id)}${shape(e)}`);
  for (const r of model.relations) if (ids.has(r.from) && ids.has(r.to)) out.push(`  ${m(r.from)} -->|"${esc(r.label)}"| ${m(r.to)}`);
  return out.join("\n") + "\n";
}

// ---------------------------------------------------------------- command line

if (import.meta.main) {
  const [cmd = "brief", ...args] = Bun.argv.slice(2);
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const top = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"]).stdout.toString().trim();
  const root = flag("--root") ?? top;
  if (!root) { console.error("archmap: not inside a git work tree; pass --root <repository>"); process.exit(2); }
  const modelPath = flag("--model") ?? MODEL_PATH;
  const { model, problems } = loadModel(root, modelPath);
  if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
  const facts = measure(root, model);
  const write = async (text: string) => { const out = flag("--out"); if (out) { await Bun.write(out, text); console.log(`wrote ${out} (${text.length} bytes)`); } else process.stdout.write(text.endsWith("\n") ? text : text + "\n"); };
  switch (cmd) {
    case "brief": await write(brief(model, facts, args[0]?.startsWith("--") ? undefined : args[0])); break;
    case "where": await write(args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--")).map((p) => where(model, facts, p)).join("\n\n")); break;
    case "impact": await write(impact(model, facts, args[0] ?? "")); break;
    case "json": await write(JSON.stringify(toJson(root, model, facts, modelPath))); break;
    case "html": await write(toHtml(toJson(root, model, facts, modelPath))); break;
    case "likec4": await write(toLikeC4(model)); break;
    case "mermaid": await write(toMermaid(model)); break;
    case "check": {
      const r = check(root, model, facts, problems, modelPath);
      const counted = model.elements.filter((e) => e.code).length;
      console.log(`${model.elements.length} elements (${counted} with code), ${facts.edges.size} measured import pairs, ${model.relations.length} relations, ${model.flows.length} scenarios; ${facts.unresolved} imports unresolved`);
      if (r.layerDebt.length) console.log(`layer debt (imports against the layer ranks, reported, not failed): ${r.layerDebt.length} pairs; largest: ${r.layerDebt.slice(0, 8).map((d) => `${d.from}->${d.to} ${d.imports}`).join(", ")}`);
      for (const p of r.problems) console.log(`PROBLEM ${p}`);
      if (r.problems.length) process.exit(1);
      console.log("ok");
      break;
    }
    default:
      console.error(`unknown command ${cmd}; see README.md`);
      process.exit(2);
  }
}
