// Cross-platform: run vitest with PERF=1.
import { spawnSync } from "node:child_process";
const r = spawnSync("npx", ["vitest", "run", "--silent=false"], { stdio: "inherit", shell: true, env: { ...process.env, PERF: "1" } });
process.exit(r.status ?? 1);
