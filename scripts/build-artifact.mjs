// Turns the single-file Vite build (dist/index.html) into an Artifact page.
// The Artifact publisher wraps the page in its own <!doctype><html><head><body>
// skeleton, so the page must start with its <title> and carry no document
// tags of its own. Everything (JS, CSS) is already inlined by the build.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const src = readFileSync("dist/index.html", "utf8");

const head = /<head>([\s\S]*?)<\/head>/i.exec(src)?.[1] ?? "";
const body = /<body>([\s\S]*?)<\/body>/i.exec(src)?.[1] ?? "";

const pick = (re) => [...head.matchAll(re)].map((m) => m[0]);
const title = pick(/<title>[\s\S]*?<\/title>/gi);
const metas = pick(/<meta\s+name="claude:[^"]+"[^>]*>/gi);
const links = pick(/<link\b[^>]*>/gi);
const styles = pick(/<style\b[^>]*>[\s\S]*?<\/style>/gi);
const scripts = pick(/<script\b[^>]*>[\s\S]*?<\/script>/gi);

if (!title.length || !scripts.length) {
  throw new Error("build-artifact: expected a <title> and an inlined <script> in dist/index.html");
}

// Order matters: <title> must sit in the first 8KB of the file.
const page = [
  ...title,
  ...metas,
  ...links,
  ...styles,
  body.replace(/<script\b[\s\S]*?<\/script>/gi, "").trim(),
  ...scripts.map((s) => s.replace(/<script type="module" crossorigin>/i, '<script type="module">')),
].join("\n");

mkdirSync("dist-artifact", { recursive: true });
writeFileSync("dist-artifact/bidpilot.html", page);
console.log(`dist-artifact/bidpilot.html  ${(page.length / 1024).toFixed(1)} KiB`);
