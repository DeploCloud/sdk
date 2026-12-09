export type CheckStep =
  | "size"
  | "paths"
  | "checksums"
  | "manifest"
  | "locales"
  | "db"
  | "static"
  | "analysis";

export class PackageError extends Error {
  readonly step: CheckStep;
  constructor(step: CheckStep, message: string) {
    super(`${step}: ${message}`);
    this.name = "PackageError";
    this.step = step;
  }
}
