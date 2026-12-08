// SPDX-License-Identifier: GPL-3.0-or-later
/** The git dialogs opened from anywhere (the palette, the explorer, the Changes view). */
import { ForkHost } from '../github/ForkDialog';
import { PublishHost } from '../github/PublishDialog';
import { BranchPickerHost } from './BranchPicker';
import { CloneHost } from './CloneDialog';
import { TagHost } from './TagDialog';

/** Mount once near the root: the git dialog that is open, if any. */
export function GitHosts() {
  return (
    <>
      <CloneHost />
      <BranchPickerHost />
      <TagHost />
      <PublishHost />
      <ForkHost />
    </>
  );
}
