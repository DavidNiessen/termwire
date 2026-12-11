---
title: Split panes
description: Split a tab into panes of terminals, file explorers and editors, resize, move and maximize them, and broadcast keystrokes to all its terminals.
---

# Split panes

Split a tab to see several things at once: a shell next to the file it works on, two servers side by side, a log above the terminal you fix things in. Each part of a split tab is a **pane**, and panes can be terminals, [file explorers](/guide/sftp) or [editors](/guide/editor), mixed freely.

The quickest way in: press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> (<kbd>⌘</kbd>+<kbd>D</kbd> on macOS) in a terminal to split it to the right. Then drag the divider to resize, drag a pane's header to move it, and press <kbd>Mod</kbd>+<kbd>W</kbd> to close the pane you are in. (<kbd>Mod</kbd> is <kbd>⌘</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.)

A file you open from a terminal opens as an editor pane on its right (see [Where a file opens](/guide/opening-files#where-a-file-opens)). A split has no toolbar of its own: everything lives in the pane headers, their menus, the tab's right-click menu, the title bar and the command palette.

## Splitting

- **Split right** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>, <kbd>⌘</kbd>+<kbd>D</kbd> on macOS) or **split down** (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>, <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>D</kbd>) splits the focused pane in two: a terminal, a file explorer or an editor, in a tab of its own or already in a split. The buttons are also in the title bar (the split icon), in a pane's header, in the tab's right-click menu, in a file explorer's **Split** menu and in the command palette.
- A terminal's [block menu](/guide/command-blocks#block-menu) (right-click a finished command) can also split to the left or upwards: **Split pane left**, **Split pane up**.
- The new pane is like the pane you split: another connection to the same host, or a local shell with the same profile in the same directory; beside a file explorer, another file explorer (on this device next to a host, so you can copy between them, otherwise the home folder of the same place); beside an editor, another editor pane with the same file (an edit in one shows in the other).
- **Split right/down with file explorer** (in a terminal pane's menu, the title bar's split menu and the command palette) opens a file explorer at the terminal's machine and working directory instead; **Split right/down with terminal** (in the menus of file explorers and editors) opens a terminal in the folder the file explorer or editor shows: a local shell, or a new SSH connection that changes to that folder.
- Splitting in the same direction again divides that pane's space, so you can build any layout: three columns, a large pane with two stacked ones beside it, and so on. A tab holds up to 16 panes; a pane that is too small to split says so.
- In the **new-tab dialog** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd>, <kbd>⌘</kbd>+<kbd>O</kbd>), tick several hosts and choose **Create workspace** to open them as panes of one tab, in a grid.

## Pane headers

Each pane has a slim header, in the pane's own colours: its kind and title in the middle (a terminal's working directory or program, with a dot while it is connecting, after it disconnected, or blue for output you have not seen), and at the right **⋮** (the pane's menu) and **×** (close the pane). While you hover the header, or the keyboard is in it, **split right**, **split down** and **maximize** appear before them. An editor's header shows the name of its file, or the tabs of its files (see [Editor panes](/guide/editor#editor-panes)).

Drag a header to move its pane, double-click it to maximize the pane, and right-click it for the pane's menu.

## Focus

The focused pane (the one your typing goes to) has a small triangle in your accent colour in its top-left corner. **Dim inactive panes** (Settings → Appearance → Colours) also dims the panes that do not have the keyboard. Click a pane to focus it, or move with <kbd>Alt</kbd>+arrow keys (<kbd>⌘</kbd>+<kbd>⌥</kbd>+arrows on macOS) to the pane in that direction. <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>→</kbd> / <kbd>←</kbd> (<kbd>⌘</kbd>+<kbd>]</kbd> / <kbd>[</kbd>) goes through the panes in order. A focused file explorer takes the keyboard in its file list (arrows, <kbd>Enter</kbd>, <kbd>Delete</kbd>…); in a split, <kbd>Backspace</kbd> rather than <kbd>Alt</kbd>+<kbd>↑</kbd> goes up a folder there.

While a file explorer or editor pane is focused, the [project explorer](/guide/files) and the side panel follow the terminal of the split you used last. Files you open go to the split's editor pane you used last.

## Resizing

- Panes sit edge to edge, with a hairline between them. Drag a **divider**: its grab area is wider than the line, which turns your accent colour when you hover it a moment or drag it. **Double-click** it to make the panes on both sides equal, or use **Equal sizes** in a pane's menu or the command palette for the whole tab.
- From the keyboard, <kbd>Alt</kbd>+<kbd>Shift</kbd>+arrows (<kbd>⌘</kbd>+<kbd>⌃</kbd>+arrows) move the nearest divider of the focused pane in that direction. Dividers can also be focused with <kbd>Tab</kbd> and moved with the arrow keys.
- Sizes are proportions, so the layout keeps its shape when the window changes size. Panes keep a minimum size while you drag.

## Maximizing

**Maximize** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Enter</kbd>, <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>Enter</kbd>, the ⤢ button or double-clicking a pane's header) shows one pane on its own, filling the tab. Its header's ⤡ button (**Restore panes**), the shortcut again, double-clicking the header or moving focus to another pane brings the others back.

## Moving panes

Drag a pane by its **header**, or a **tab** from the tab bar (a terminal, a file explorer, an editor or a whole split) while the target tab is showing. A file's tab in an editor pane's header can be dragged too: onto the tab bar it becomes an editor tab of its own, onto a pane's edge a new editor pane (see [Editor panes](/guide/editor#editor-panes)). A highlight shows where it will land:

- an **edge** of a pane puts it on that side of the pane,
- the **centre** of a pane swaps the two (a tab you drop there takes the pane's place, and the pane becomes a tab where the dragged tab was),
- the **tab bar** turns a pane into a tab of its own. **Move to new tab** in a pane's menu does the same.

Hover over another tab while dragging to switch to it, then drop into one of its panes. Press <kbd>Esc</kbd> to cancel a drag. Sessions keep running while they move: nothing reconnects.

## Closing

<kbd>Mod</kbd>+<kbd>W</kbd> or a pane's **×** closes the focused pane (in an editor, <kbd>Mod</kbd>+<kbd>W</kbd> closes its file, and the pane goes with its last file); when one pane is left, it becomes a normal tab again: a terminal, a file explorer or an editor. As with tabs, closing a pane in which a command is still running, or an editor with unsaved files, asks first.

Closed something by mistake? **Undo** on the message shown right after, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> (<kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>T</kbd> on macOS) or **Reopen closed** in the tab menu puts a pane back into its split, beside the pane it was split from and at the size it had, focused, as the same kind of pane: a terminal on the same host or with the same profile and folder, a file explorer at its folder, an editor with its files. Closing the last but one pane and undoing it turns the tab back into the split it was. A whole split tab you closed comes back with its layout, sizes, focused and maximized pane and names (broadcast stays off). See [Close and reopen tabs](/guide/terminal#close-and-reopen-tabs).

## Broadcast

**Broadcast** sends every keystroke typed into one terminal of a split to all of its terminals, handy for running the same update on a fleet, or comparing output side by side. Only terminals take part: file explorer and editor panes are left out, and broadcast is offered once a split has two terminals or more. Turn it on or off with:

- the **broadcast button** (the antenna) in the title bar, shown while such a split is the active tab,
- **Broadcast input to all terminals** in a terminal pane's menu (⋮ or right-click its header) or the split's tab menu,
- the command palette, or <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd>.

While it is on, the title bar's button and the split's tab icon are red, every terminal is outlined in red and its header shows a red **Broadcast** badge (an antenna alone in a narrow pane); click a badge to stop. It also stops by itself when fewer than two terminals are left. Turn it off before typing anything host-specific.

::: warning
Broadcast sends exactly what you type, including mistakes, to every host at once. Snippets can also [run on many hosts](/guide/snippets#running-on-several-hosts) with a confirmation step instead.
:::

## Restoring

**Reopen tabs on start** (Settings → General) also brings back your split tabs, layouts, file explorer panes and editor panes (with their files, read again from disk) included.

## Phones

Phones show one pane at a time: the chips above the pane switch between the panes of a tab, terminals, file explorers and editors alike, and the **×** on the chip of the pane shown closes it (**Undo** appears at the top of the screen, and the tab's **⋮** menu lists the last five things you closed under **Reopen closed**). Dragging is not available there; a file explorer's **Split** menu splits it (with another file explorer or a terminal) and its **Close pane** closes it too. Broadcast is in the command palette and the tab's menu there.

## Tips

- A [snippet](/guide/snippets) can run in **All tabs** at once, and a [runbook](/guide/runbooks) runs checked steps on many hosts: often safer than broadcast for the same command everywhere.
- Give the hosts of a split distinct terminal themes per environment to see at a glance which pane is production.
- Every pane shortcut can be changed in **Settings → Shortcuts**; see [Keyboard shortcuts](/guide/keyboard-shortcuts#split-panes).
