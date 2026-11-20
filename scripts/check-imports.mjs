// Fails if any source file imports a framework or service SDK. The package must stay
// framework-free: no Next.js, no server-only, no Prisma, no Sentry.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FORBIDDEN = /from\s+["'](next(\/.*)?|server-only|@prisma\/[^"']*|@sentry\/[^"']*)["']|import\s+["'](server-only|next(\/.*)?)["']/;
const bad = [];
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|mts|cts|js|mjs)$/.test(e.name) && FORBIDDEN.test(readFileSync(p, "utf8"))) bad.push(p);
  }
};
walk("src");
if (bad.length) {
  console.error("Forbidden framework imports in:\n  " + bad.join("\n  "));
  process.exit(1);
}
