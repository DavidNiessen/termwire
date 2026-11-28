// SPDX-License-Identifier: GPL-3.0-or-later
/** Local AI preferences (vault settings document `ai`). AI is off by default. */
export interface AiSettings {
  enabled: boolean;
  /** Allow attaching selected terminal text as context. */
  useSelection: boolean;
  /** The user answered the offer to set up the local AI after unlocking (never ask again). */
  offerDismissed: boolean;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  enabled: false,
  useSelection: true,
  offerDismissed: false,
};
