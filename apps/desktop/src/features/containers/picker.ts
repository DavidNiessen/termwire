// SPDX-License-Identifier: GPL-3.0-or-later
/** Opening the containers picker from anywhere (a host's menu, the palette, the new-tab dialog). */

export const CONTAINERS_PICKER_EVENT = 'termwire:containers-picker';

export interface ContainersPickerRequest {
  /** The saved host to look on; `null`: this device (on phones: the first host). */
  hostId: string | null;
}

/** Opens the containers picker on host `hostId`, or on this device. */
export function openContainersPicker(hostId: string | null = null): void {
  window.dispatchEvent(
    new CustomEvent<ContainersPickerRequest>(CONTAINERS_PICKER_EVENT, { detail: { hostId } }),
  );
}
