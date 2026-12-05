// SPDX-License-Identifier: GPL-3.0-or-later
/** Session log preferences stored in the vault settings document `logging` (read by the core). */
export interface LoggingSettings {
  enabled: boolean;
  /** How many logs to keep that are not bookmarked (the most recent ones). */
  keepCount: number;
  /** The most all logs together may take up, in MiB. */
  maxSizeMb: number;
}

export const DEFAULT_LOGGING_SETTINGS: LoggingSettings = {
  enabled: true,
  keepCount: 100,
  maxSizeMb: 1024,
};

/** The ranges the core brings the numbers into (`LoggingPrefs` in `prefs.rs`). */
export const KEEP_COUNT_RANGE = { min: 1, max: 10_000 } as const;
export const MAX_SIZE_MB_RANGE = { min: 10, max: 1_048_576 } as const;
