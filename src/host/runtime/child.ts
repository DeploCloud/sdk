import { serveRuntime } from "./process.js";
import { quickjsRuntime } from "./quickjs.js";

// The Extension Host process the panel forks (processRuntime): QuickJS workers and nothing else.
serveRuntime(quickjsRuntime());
