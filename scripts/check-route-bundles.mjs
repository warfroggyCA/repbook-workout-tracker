import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { strict as assert } from "node:assert";

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const { routeGzipBytes: limits } = readJson("docs/production-performance-budgets.json");
const { rootMainFiles } = readJson(".next/build-manifest.json");
assert(Array.isArray(rootMainFiles) && rootMainFiles.length, "Missing shared runtime");
assert(Object.keys(limits).length, "Missing route budgets");

const sizes = new Map();
function chunkSize(path, extension) {
  assert(/^static\/chunks\/[\w.-]+$/.test(path) && path.endsWith(extension),
    "Unexpected client chunk path");
  if (!sizes.has(path)) {
    const bytes = readFileSync(`.next/${path}`);
    assert(bytes.length, "Unexpected empty client chunk");
    sizes.set(path, gzipSync(bytes).length);
  }
  return sizes.get(path);
}

// Read the generated data without executing the client reference manifest.
// Include shared layouts and runtime once per route, even across parallel slots.
for (const [route, limit] of Object.entries(limits)) {
  assert(/^\/[\w[\]/-]+$/.test(route) && Number.isSafeInteger(limit) && limit > 0);
  const page = `/(main)${route}/page`;
  const source = readFileSync(`.next/server/app${page}_client-reference-manifest.js`, "utf8");
  const assignment = `globalThis.__RSC_MANIFEST["${page}"] = `;
  const line = source.split("\n").find((line) => line.startsWith(assignment));
  assert(line, `No Next.js client manifest for ${route}. Run npm run build first.`);
  const { entryJSFiles, entryCSSFiles } = JSON.parse(line.slice(assignment.length).replace(/;$/, ""));
  assert(entryJSFiles[`[project]/src/app${page}`]?.length, `Missing route entry for ${route}`);
  const js = new Set([...rootMainFiles, ...Object.values(entryJSFiles).flat()]);
  const css = new Set(Object.values(entryCSSFiles).flat().map(({ path }) => path));
  assert(css.size, `Missing styles for ${route}`);
  const scripts = [...js].reduce((sum, file) => sum + chunkSize(file, ".js"), 0);
  const styles = [...css].reduce((sum, file) => sum + chunkSize(file, ".css"), 0);
  const bytes = scripts + styles;
  console.log(`${route}  JS ${scripts}  CSS ${styles}  gzip bytes ${bytes} / ${limit}`);
  if (bytes > limit) process.exitCode = 1;
}
