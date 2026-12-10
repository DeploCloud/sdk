import { writeFileSync } from "node:fs";
import { buildPrelude } from "../src/host/runtime/quickjs.js";

// The worker bootstrap as one script beside the runtime, so Deplo needs no bundler at run time.
writeFileSync(
  "dist/host/runtime/prelude.js",
  await buildPrelude(new URL("../src/host/runtime/bootstrap.ts", import.meta.url).pathname),
);
