// Run 51067898871 used SCENE_YIELD_FLOOR_WORDS in generate-video.js without importing it. The
// failure was swallowed by a catch and logged as "Script quality repair failed (non-fatal, script
// unchanged): SCENE_YIELD_FLOOR_WORDS is not defined", so the repair never ran for that whole run
// and the numbers reported were of an un-repaired script. node --check resolves no identifiers, and
// import-graph.test.mjs only checks that imports which exist are exported. This checks the other
// direction, narrowly: a name that some module in scripts/ exports must be imported (or declared)
// wherever another module uses it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = () => readdirSync(path.join(ROOT, "scripts")).filter((f) => f.endsWith(".js") || f.endsWith(".mjs"));

function exportedNames(src) {
  const names = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function|class)\s+([A-Za-z0-9_$]+)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s+(?:const|let|var)\s+([A-Za-z0-9_$]+)/g)) names.add(m[1]);
  return names;
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");
}

test("an ALL_CAPS constant exported by one script is imported wherever another script uses it", () => {
  const sources = new Map();
  for (const file of files()) sources.set(file, stripComments(readFileSync(path.join(ROOT, "scripts", file), "utf8")));
  const exported = new Set();
  for (const src of sources.values()) for (const name of exportedNames(src)) if (/^[A-Z][A-Z0-9_]{2,}$/.test(name)) exported.add(name);

  const problems = [];
  for (const [file, src] of sources) {
    const declared = new Set(exportedNames(src));
    for (const m of src.matchAll(/(?:const|let|var|function|class)\s+([A-Za-z0-9_$]+)/g)) declared.add(m[1]);
    for (const m of src.matchAll(/import\s*(?:\{([^}]*)\}|([A-Za-z0-9_$]+))/g)) {
      if (m[2]) declared.add(m[2]);
      if (m[1]) for (const part of m[1].split(",")) {
        const bits = part.trim().split(/\s+as\s+/);
        for (const bit of bits) if (bit.trim()) declared.add(bit.trim());
      }
    }
    // const { A, B } = await import("...") is a real import
    for (const m of src.matchAll(/const\s*\{([^}]*)\}\s*=\s*await\s+import\(/g)) {
      for (const part of m[1].split(",")) {
        const bits = part.trim().split(/\s+as\s+/);
        const name = (bits[1] || bits[0] || "").trim();
        if (name) declared.add(name);
      }
    }
    for (const name of exported) {
      if (declared.has(name)) continue;
      if (new RegExp(`(^|[^.\\w$"\x27\`])${name}\\b`, "m").test(src)) problems.push(`${file}: uses ${name} without importing it`);
    }
  }
  assert.deepEqual(problems, []);
});
