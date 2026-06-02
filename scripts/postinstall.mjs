// Runs after `npm install`/`npm ci` at the backend root. Applies our two source
// patches, each guarded by file existence so a missing script never crashes the
// install. (In the generated .medusa/server copy the parent package.json's
// postinstall is invoked WITHOUT the scripts/ dir — the outer existsSync guard in
// package.json no-ops there, so this file only ever runs at the repo root.)

import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

for (const script of ["patch-admin-branding.mjs", "patch-paystack-rounding.mjs"]) {
  const file = join(here, script);
  if (!existsSync(file)) continue;
  try {
    execFileSync(process.execPath, [file], { stdio: "inherit" });
  } catch (err) {
    console.warn(`[postinstall] ${script} failed (continuing):`, err?.message ?? err);
  }
}
