---
title: File explorer & SFTP
description: 'File explorer tabs for this device and your hosts over SFTP: open as many as you like, split them like terminals (also next to terminals) to copy between places, multi-select, drag and drop (also from your file manager), transfers with resume, permissions and edit-and-upload.'
---

# File explorer & SFTP

A **file explorer tab** shows the files of **this device** or of any saved host, like Explorer or Finder inside Termwire. Use it to browse a server, and to copy files between your computer and a server (or between two servers) by dragging them from one pane to the other. Files on a host are read and written over **SFTP**, through the host's saved connection settings (jump hosts, proxy, credentials), so there is nothing extra to set up.

File explorers are tabs like terminals: open as many as you like, rename them, drag them to reorder, close them with the middle mouse button and bring them back with **Reopen closed tab**. A file explorer shows one place; **split** it like a terminal to show another place beside it (your computer next to a server, or two servers) or put a terminal next to it.

On this page <kbd>Mod</kbd> means <kbd>⌘</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Copy files to or from a server

1. Open a file explorer on the host: **Open in file explorer** in the host's menu, or the folder button next to **Connect** in its details.
2. Click **Split** at the top right of the tab and choose **Split right**. The new pane shows this device.
3. Go to the folders you want in each pane, then drag files from one pane to the other. Or select them and choose **Upload to …** / **Download to this device**.

The progress ring on each file shows how far the copy is; see [Transfers](#transfers).

## Opening a file explorer

- The **▾** next to the title bar's **+**: **File explorer on this device**, or **File explorer on a host** and pick the host.
- The new-tab dialog (**+**, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd> / <kbd>⌘</kbd>+<kbd>O</kbd>): **File explorer on this device**, or the folder button next to any host (search for it to find hosts that are not listed).
- <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>H</kbd> opens a file explorer on this device.
- The command palette: **New file explorer tab**, or **File explorer on _host_** for any host.
- On a host in the vault: **Open in file explorer** in its menu, or the folder button next to **Connect** in its details.
- **Files** in the [Containers](/guide/containers) dialog browses a Docker or Podman container or Kubernetes pod, on this device or on a host.
- **Show in file explorer** in the [project explorer](/guide/files) and the [editor's](/guide/editor) explorer shows that folder in a file explorer tab: one that shows the same place already (the active one first), or a new one.

On phones, file explorers are session tabs like terminals: open them from **Connections → +** (the new-tab dialog) or the command palette.

The tab is named after the place and the folder it shows, for example `web-1: app`, until you rename it. With **Settings → General → Reopen tabs on start** on, file explorer tabs come back after unlocking with the places and folders they showed.

## Browsing

Each file explorer has a place picker at its top left (**Choose a location**): switch it to this device or any host. A pane on a host opens in your home directory there.

Navigate with double-click, **Back**/**Forward**, the path bar (double-click it to type a path) and **Refresh**. A folder on this device follows the disk: files and folders other programs create, delete or rename show at once. A folder on a server is read again every 10 seconds while its file explorer is in view and Termwire has focus, and at once when either comes back. **Filter** the listing and sort by name, date or size from the column headers.

Hidden files (names that start with a dot, and on Windows files with the hidden attribute) are listed, dimmed; turn off **Settings → Editor → Show hidden files** to leave them out of file explorers and the [project explorer](/guide/files).

## Splitting

File explorers split exactly like terminals: they become [panes of a split tab](/guide/workspaces), with the same headers, dividers, shortcuts, maximizing and dragging, and a split can mix both.

- **Split** (the button at the top right of a file explorer tab) has **Split right**, **Split down**, **Split right with terminal** and **Split down with terminal**. <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> / <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> (<kbd>⌘</kbd>+<kbd>D</kbd> / <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>D</kbd>), the tab's right-click menu and the command palette split too. In a split, the pane's header has these actions.
- A new file explorer opens on this device beside a host, otherwise at the home folder of the same place; change its place with its picker. A new terminal opens in the folder shown: a local shell, or an SSH connection to the host that changes to that folder.
- A terminal pane's menu has **Split right/down with file explorer**: a file explorer at the terminal's machine and working directory.
- Drag a file explorer tab onto the edge of a terminal (or a terminal onto a file explorer) to split it; drag a pane's header to the tab bar, or use **Move to new tab**, to take it out again.
- **Close pane** (the pane's **×**, or <kbd>Mod</kbd>+<kbd>W</kbd>) removes a pane; the last one left becomes a tab of its own again.

On phones the panes take turns: the chips above them switch between them.

## Selecting files

Each list works like a desktop file manager:

- **Click** selects one entry, <kbd>Mod</kbd>+click adds or removes one, and <kbd>Shift</kbd>+click selects everything from the last clicked entry.
- <kbd>Mod</kbd>+<kbd>A</kbd> selects all (also **Actions → Select all**), <kbd>Esc</kbd> clears the selection, and clicking the empty area below the list does too.
- With the list focused, <kbd>↑</kbd>/<kbd>↓</kbd>, <kbd>Home</kbd>/<kbd>End</kbd> and <kbd>PgUp</kbd>/<kbd>PgDn</kbd> move through it and <kbd>Shift</kbd> extends the selection. See [Keyboard shortcuts](/guide/keyboard-shortcuts#file-explorer) for the rest.
- On touch screens, **long-press** an entry to start selecting; then tap entries to add or remove them. Tapping a folder otherwise opens it.

The bar at the bottom of each file explorer shows how many entries are selected and has buttons to copy them to another file explorer of the split (with several, it asks which), delete them, open the full menu (**More actions**) and clear the selection.

## File operations

Double-click a file to open it in Termwire's [editor](/guide/editor), in an editor pane beside the file explorer (or, with **Settings → Editor → Open files with → The system's app**, in your default application).

Right-click (or use **Actions**) for:

- **Open in editor**, **Open with system app** (see [Edit locally](#edit-locally)) and **Download**.
- **Upload to …** / **Download to this device** / **Copy to other pane**, in a split with another file explorer (**Copy to pane** lists them when there are several).
- **Rename**, **New folder**, **Delete** and **Permissions…** (octal, for example `644`).

Right-clicking a selected entry acts on the whole selection; right-clicking any other entry selects just that one first.

Deleting asks once for the whole selection and lists what will go. Deleting a folder is recursive but **never follows symbolic links**, so a link to `/` cannot take your system with it.

## Drag and drop

Drag one entry, or everything selected, and drop it:

| Drop onto                                          | What happens                                                      |
| -------------------------------------------------- | ----------------------------------------------------------------- |
| A folder in the same pane                          | **Moves** the entries into it (a rename on the server)            |
| A folder of the path bar in the same pane          | **Moves** them up into that folder                                |
| Another file explorer, its folders or its path bar | **Copies** them there (upload, download or server-to-server copy) |

The target is highlighted while you drag, and the label next to the pointer shows how many entries you are dragging and whether they will be moved or copied. A folder cannot be dropped onto itself or into one of its own subfolders, and dropping entries onto the folder they are already in does nothing. Press <kbd>Esc</kbd> to cancel a drag. SFTP has no server-side copy, so drags within a pane always move and drags between panes always copy.

### From your file manager

Drag files and folders from Windows Explorer, Finder or your Linux file manager onto a pane, or onto one of its folders, to upload them there. Folders are uploaded with everything in them, through the same transfers. Dragging files out of Termwire into your file manager is not supported yet; use **Download** or a pane on this device instead. This is a desktop feature; phones and tablets have no drag-in from other apps.

### Name conflicts

If entries with the same names already exist in the target folder, Termwire lists them and asks whether to **Keep both** (the new copy is named `name (1).ext`), **Overwrite** (files are replaced, folders merged) or **Skip these**. Moves offer only **Keep both** and **Skip these**; they never replace anything.

## Transfers

Drag files between the panes (or select them and choose **Upload to …** / **Download to this device**) to queue a transfer. Its progress is drawn as a ring around the file's icon: on the file you are copying, and on a placeholder row in the folder it goes to until it arrives, in every file explorer tab that shows those folders. Click the ring to cancel. A finished transfer shows a tick for a moment and the listings refresh; if one fails, a notification says why. Transfers keep running when you switch or close tabs.

- Transfers run in parallel (with a concurrency limit) and pipeline SFTP requests for speed.
- Data is written to a temporary `<name>.sshc-part` file and renamed when complete, so an interrupted transfer never leaves a truncated file under the real name.
- An interrupted transfer is **resumed** from where it stopped if the partial file still matches the source.
- Folders are copied recursively; symbolic links inside them are skipped. Server-to-server copies are streamed through your device.
- File names received from a server are validated before they are used locally; entries such as `../../.bashrc` are dropped and reported, so a malicious server cannot write outside the target folder.

## Edit locally

To edit a server's file in Termwire's own editor, just double-click it: it is opened and saved on the server. To use another program instead, choose **Open with system app** on a host's file: Termwire downloads it into a private temporary folder (mode `0700`, files `0600`) and opens it with your default application. When you save, Termwire notices the change and offers to upload it.

- The upload **refuses to overwrite** the remote file if it changed on the server since you opened it, so you do not clobber someone else's edit.
- Remote permissions are preserved, and the upload uses the same part-file-and-rename approach.
- The temporary copy is removed when the edit session ends.

Change detection is available in the desktop apps.

## Connections

File explorer panes on a host and transfers reuse a pooled SSH connection per host (including its jump hosts, proxy and credentials) instead of logging in again for every operation, however many tabs show that host. A container's files go through the same connection to its host; containers have no SFTP, so they are read with `sh` in the container (see [Containers](/guide/containers#files)).

## Project explorer or file explorer?

The [project explorer](/guide/files) is a tree beside a terminal that follows the terminal's folder, for working in a project. File explorer tabs are for browsing places on their own and copying files between them.

---

**Related:** [Opening files](/guide/opening-files) · [Project explorer](/guide/files) · [Hosts and groups](/guide/hosts-and-groups)
