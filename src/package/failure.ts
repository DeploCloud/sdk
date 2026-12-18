/** The install checks, in the order Deplo runs them (extension-package.md §5, checks 1 to 5). */
export type CheckName = "size" | "paths" | "checksums" | "signature" | "manifest";

/** Thrown inside the checks, turned into a failed result by checkPackage. */
export class Failure extends Error {
  constructor(
    readonly check: CheckName,
    message: string,
  ) {
    super(message);
  }
}
