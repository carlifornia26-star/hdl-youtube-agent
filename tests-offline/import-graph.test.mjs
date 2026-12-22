// Run 51063504237 died in three minutes with "does not provide an export named
// 'REPAIR_TARGET_MAX_WORDS'" - generate-video.js imported a constant that was never exported, and
// every offline test passed because none of them loads that module. Syntax checks do not resolve
// exports either. This walks every relative import in scripts/ and asserts the name exists as an
// export in the target file, statically, so the suite catches the class before a run does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function scripts(dir) {
  return readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith(".js") || f.endsWith(".mjs"));
}

function exportsOf(file) {
  const src = readFileSync(file, "utf8");
  const names = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z0-9_$]+)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s+(?:const|let|var|class)\s+([A-Za-z0-9_$]+)/g)) names.add(m[1]);
  // export { a, b as c }
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(",")) {
      const bits = part.trim().split(/\s+as\s+/);
      const name = (bits[1] || bits[0] || "").trim();
      if (name) names.add(name);
    }
  }
  if (/export\s+default/.test(src)) names.add("default");
  if (/export\s+\*/.test(src)) names.add("*");
  return names;
}

function importSpecs(file) {
  const src = readFileSync(file, "utf8");
  const out = [];
  for (const m of src.matchAll(/import\s+(?:([A-Za-z0-9_$]+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*["'](\.[^"']+)["']/g)) {
    const [, defaultName, named, spec] = m;
    const names = [];
    if (defaultName) names.push("default");
    if (named) {
      for (const part of named.split(",")) {
        const bits = part.trim().split(/\s+as\s+/);
        if (bits[0]) names.push(bits[0].trim());
      }
    }
    out.push({ spec, names });
  }
  return out;
}

test("every relative import in scripts/ names an export that exists", () => {
  const problems = [];
  for (const file of scripts("scripts")) {
    const full = path.join(ROOT, "scripts", file);
    for (const { spec, names } of importSpecs(full)) {
      const target = path.resolve(path.dirname(full), spec);
      let available;
      try {
        available = exportsOf(target);
      } catch {
        problems.push(`${file}: cannot read ${spec}`);
        continue;
      }
      if (available.has("*")) continue;
      for (const name of names) {
        if (name && !available.has(name)) problems.push(`${file}: imports ${name} from ${spec}, which does not export it`);
      }
    }
  }
  assert.deepEqual(problems, []);
});
