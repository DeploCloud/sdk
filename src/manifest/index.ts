export {
  DEPLO_CAPABILITIES,
  type DeploCapability,
  EXTENSION_ACTIONS,
  EXTENSION_ONLY_PERMISSIONS,
  type ExtensionAction,
  type ExtensionOnlyPermission,
  NEVER_GRANTED,
  PARAMETRIZED_PERMISSIONS,
  type ParametrizedPermission,
} from "./catalog.js";
export { type Manifest, manifestSchema, type ParseResult, parseManifest, SLUG } from "./schema.js";
export { compareSemver, SEMVER } from "./semver.js";
