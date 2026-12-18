import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { execSync } from "node:child_process";

if (!existsSync(".env")) copyFileSync(".env.example", ".env");
mkdirSync("data", { recursive: true }); // yours, before Docker can create it as root
let env = readFileSync(".env", "utf8");
if (!/^APP_SECRET=[0-9a-f]{64}\s*$/m.test(env)) {
  env = env.replace(/^APP_SECRET=.*$/m, "") .trimEnd() + `\nAPP_SECRET=${randomBytes(32).toString("hex")}\n`;
  writeFileSync(".env", env);
  console.log("Generated APP_SECRET in .env");
}
console.log("Installing Playwright Chromium…");
execSync("npx playwright install chromium", { stdio: "inherit" });
console.log("Setup done. Next: set ANTHROPIC_API_KEY in .env (or run `ant auth login`), then `npm run dev`.");
