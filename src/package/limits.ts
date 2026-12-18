const MB = 1024 * 1024;

/** The v1 limits of a .depx, in bytes: starting numbers, revisited with real data. */
export const LIMITS = {
  archive: 5 * MB,
  unpacked: 15 * MB,
  ratio: 10,
  files: 100,
  manifest: 64 * 1024,
  dist: 1.5 * MB,
  worker: 2 * MB,
  staticFile: 512 * 1024,
} as const;
