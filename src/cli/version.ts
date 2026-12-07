import { readFileSync } from "node:fs";

// Read at runtime: package.json sits two levels above dist/cli/.
export const VERSION: string = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
).version;
