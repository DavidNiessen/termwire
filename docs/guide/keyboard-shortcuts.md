---
title: Keyboard shortcuts
description: Default keyboard shortcuts for tabs, the command palette, the terminal (search, history, AI, command blocks, zoom), split panes and broadcast, how to change them, key sequences and the leader key, and how to use the whole app from the keyboard.
---

# Keyboard shortcuts

<kbd>Mod</kbd> is <kbd>⌘ Command</kbd> on macOS and iPadOS and <kbd>Ctrl</kbd> on Windows, Linux and Android. <kbd>Ctrl</kbd> is the Control key everywhere.

## Changing shortcuts

**Settings → Shortcuts** lists every action with its shortcuts. Click **+** and press a key combination to add one, hover a shortcut and click **×** to remove it, or reset an action (or all of them) to the defaults. Shortcuts used by two actions are marked. Your shortcuts are stored in the vault and sync with it.

A shortcut can also be a **key sequence** of up to three key combinations pressed one after the other, such as <kbd>Ctrl</kbd>+<kbd>K</kbd> <kbd>Ctrl</kbd>+<kbd>S</kbd>: after **+**, press the keys in turn; the shortcut is kept once you pause (for the [time set for the next key](#the-leader-key)), after the third key, or when you click elsewhere. <kbd>Esc</kbd> cancels. A sequence that starts like another shortcut is marked, with the reason under the action: the shorter one never runs on its own, because Termwire waits for the next key instead (adding <kbd>Mod</kbd>+<kbd>K</kbd> <kbd>Mod</kbd>+<kbd>L</kbd> means <kbd>Mod</kbd>+<kbd>K</kbd> no longer opens the command palette until you remove one of them).

Terminal shortcuts (search, the command history, suggestions…) take the key away from the shell where they apply. If you need one in the shell (say <kbd>Ctrl</kbd>+<kbd>R</kbd> for its own history search, or fzf's), remove that shortcut.

## Key sequences and the leader key

### The leader key

The leader key is a prefix, as in tmux: press it, then another key. It is off until you set one under **Settings → Shortcuts → Leader key** (click **Set…** and press it, for example <kbd>Ctrl</kbd>+<kbd>A</kbd>, <kbd>Ctrl</kbd>+<kbd>B</kbd> or <kbd>Ctrl</kbd>+<kbd>Space</kbd>). It needs <kbd>Ctrl</kbd>, <kbd>Alt</kbd> or <kbd>⌘</kbd>, or it can be a function key, so it never takes a key you type text with. Once it is set, these shortcuts work after it (as in tmux):

| Key after the leader                                | Action                                          |
| --------------------------------------------------- | ----------------------------------------------- |
| <kbd>%</kbd> / <kbd>"</kbd>                         | Split right / split down                        |
| <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> | Focus the pane left, right, above, below        |
| <kbd>O</kbd>                                        | Next pane                                       |
| <kbd>Z</kbd>                                        | Maximize / restore the pane                     |
| <kbd>X</kbd>                                        | Close the pane (in a split) or the tab          |
| <kbd>C</kbd>                                        | New terminal tab                                |
| <kbd>N</kbd> / <kbd>P</kbd>                         | Next / previous tab                             |
| <kbd>,</kbd>                                        | Rename the tab                                  |
| the leader again                                    | The leader key itself, to the terminal or field |

They are listed (as **Leader** › key) and can be changed or removed like any other shortcut, and you can add your own: press the leader first while recording. Without a leader they are dimmed and do nothing. An action whose shortcuts you changed before keeps your own list, so add the leader key there if you want it.

**Time for the next key** (1500 ms by default) is how long a sequence, after the leader or the first key of any key sequence, waits for its next key.

### While a sequence waits

After the leader (or the first key of a sequence) a small panel shows what you pressed and the keys that can follow, with their actions, and a bar for the time left. It sits at the bottom of the window on a computer, and at the top on phones and tablets, clear of the on-screen keyboard and the terminal's key bar. Until the sequence ends, no key reaches the terminal, the editor or a text field:

- A key that completes a sequence runs its action.
- A key that continues none ends the sequence and is dropped, so a mistyped key never lands in the shell.
- <kbd>Esc</kbd>, the timeout, a click or switching to another window cancel it.
- The leader pressed twice goes through as the key itself, as if no leader were set: <kbd>Ctrl</kbd>+<kbd>A</kbd> twice moves to the start of the line in the shell (not the text-editor shortcut that selects it), or reaches tmux or another program running in the terminal. In a text field it does what the key does there.
- <kbd>Shift</kbd> and other modifiers on their own, and a key held down, change nothing.

The leader key works everywhere, also where the shell, a full-screen program or the code editor would otherwise get it, so choose one you can spare (its own meaning stays one press away, pressed twice). Other key sequences follow the rules of single shortcuts: their first key stays with the shell or the code editor where those keep it (see below), and terminal and editor sequences only start in a terminal or an editor. A sequence starting with <kbd>Mod</kbd>+<kbd>K</kbd>, or a leader on it, also keeps the editor's own <kbd>Mod</kbd>+<kbd>K</kbd> chords off, as the command palette does. Hint mode, copy mode, broadcast input and accented characters typed with dead keys work as before; a key pressed while an input method composes text (Chinese, Japanese…) never starts a sequence.

## Keys that stay with the shell

On Windows and Linux the app and the shell both use <kbd>Ctrl</kbd>, so while a terminal has focus Termwire leaves the shell the keys it edits with, and every app action also has a <kbd>Ctrl</kbd>+<kbd>Shift</kbd> key that works there (as in Windows Terminal and other terminal apps):

- **bash, zsh, fish** (and other shells over SSH): <kbd>Ctrl</kbd>+<kbd>K</kbd> and <kbd>Ctrl</kbd>+<kbd>U</kbd> (delete to the end / start of the line), <kbd>Ctrl</kbd>+<kbd>T</kbd> (swap characters, fzf's file picker), <kbd>Ctrl</kbd>+<kbd>J</kbd>, <kbd>Ctrl</kbd>+<kbd>A</kbd>/<kbd>E</kbd>/<kbd>P</kbd>/<kbd>N</kbd>/<kbd>Y</kbd>… and <kbd>Alt</kbd>+<kbd>B</kbd>/<kbd>F</kbd>/<kbd>D</kbd>/<kbd>.</kbd>/<kbd>⌫</kbd> go to the shell. So in a terminal, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> opens a tab, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> opens the command palette and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>J</kbd> jumps; everywhere else <kbd>Ctrl</kbd>+<kbd>T</kbd>, <kbd>K</kbd> and <kbd>J</kbd> work too. <kbd>Ctrl</kbd>+<kbd>W</kbd> is the exception: it closes the tab at a shell prompt too (<kbd>Ctrl</kbd>+<kbd>Backspace</kbd> deletes a word there), and only full-screen programs get it.
- **PowerShell and cmd** do not use those keys, so there <kbd>Ctrl</kbd>+<kbd>T</kbd>, <kbd>W</kbd>, <kbd>K</kbd> and <kbd>J</kbd> stay the app's (Termwire knows the shell from [shell integration](/guide/shell-integration), or from its prompt in a local Windows terminal).
- **Full-screen programs** (vim, tmux, less, htop, nano…) get every <kbd>Ctrl</kbd> and <kbd>Alt</kbd> key with a letter, terminal shortcuts included: <kbd>Ctrl</kbd>+<kbd>F</kbd> pages down in vim and <kbd>Ctrl</kbd>+<kbd>B</kbd> is tmux's prefix there. Keys with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>, function keys, <kbd>Ctrl</kbd>+<kbd>Tab</kbd> and <kbd>Ctrl</kbd>+<kbd>PgUp</kbd>/<kbd>PgDn</kbd> stay the app's.
- At a prompt, the terminal's own features keep their keys: <kbd>Ctrl</kbd>+<kbd>F</kbd> searches, <kbd>Ctrl</kbd>+<kbd>R</kbd> opens the command history, <kbd>Ctrl</kbd>+<kbd>Space</kbd> the suggestions and <kbd>Ctrl</kbd>+<kbd>B</kbd> shows or hides the project explorer. While a command runs, <kbd>Ctrl</kbd>+<kbd>B</kbd>, <kbd>Ctrl</kbd>+<kbd>R</kbd> and <kbd>Ctrl</kbd>+<kbd>Space</kbd> go to it.

**Settings → Shortcuts** dims the keys a terminal keeps. On macOS the app's shortcuts use <kbd>⌘</kbd>, which never reaches the shell, so nothing changes there.

## Tabs

| Action                   | Windows / Linux                                                                  | macOS                                                                            |
| ------------------------ | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| New terminal tab         | <kbd>Ctrl</kbd>+<kbd>T</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd>      | <kbd>⌘</kbd>+<kbd>T</kbd>                                                        |
| Connect to a host…       | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd>                                    | <kbd>⌘</kbd>+<kbd>O</kbd>, <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>N</kbd>                |
| New file explorer tab    | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>H</kbd>                                    | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>H</kbd>                                           |
| Close tab                | <kbd>Ctrl</kbd>+<kbd>W</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>W</kbd>      | <kbd>⌘</kbd>+<kbd>W</kbd>, <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>W</kbd>                |
| Reopen closed tab/pane   | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd>                     | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>T</kbd>                                           |
| Rename tab               | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>, or double-click it                | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>R</kbd>, or double-click it                       |
| Next tab                 | <kbd>Ctrl</kbd>+<kbd>Tab</kbd>, <kbd>Ctrl</kbd>+<kbd>PgDn</kbd>                  | <kbd>⌃</kbd>+<kbd>Tab</kbd>, <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>]</kbd>              |
| Previous tab             | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Tab</kbd>, <kbd>Ctrl</kbd>+<kbd>PgUp</kbd> | <kbd>⌃</kbd>+<kbd>⇧</kbd>+<kbd>Tab</kbd>, <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>[</kbd> |
| Move tab left / right    | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>PgUp</kbd> / <kbd>PgDn</kbd>               | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>⌥</kbd>+<kbd>←</kbd> / <kbd>→</kbd>               |
| Go to tab 1–8 / last     | <kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>8</kbd> / <kbd>9</kbd> (also <kbd>Alt</kbd>)   | <kbd>⌘</kbd>+<kbd>1</kbd>…<kbd>8</kbd> / <kbd>9</kbd>                            |
| New tab with profile 1–9 | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>1</kbd>…<kbd>9</kbd>                       | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>1</kbd>…<kbd>9</kbd>                              |

The pinned Home tab counts as tab 1. **New terminal tab** opens a local shell (in the directory of the current local tab) where the device has one, and the connection picker on phones and tablets. The shell is the default [terminal profile](/guide/terminal#terminal-profiles), or the one you used last if you choose so under **Settings → Terminal → Terminal profiles**. <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>1</kbd>…<kbd>9</kbd> opens the profiles in the order of that list (hidden ones left out); like <kbd>Mod</kbd>+<kbd>1</kbd>…<kbd>9</kbd> they cannot be changed. On macOS, <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>3</kbd>…<kbd>5</kbd> are taken by the system's screenshot shortcuts unless you turn those off.

## App

| Action                                    | Shortcut                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Command palette                           | <kbd>Mod</kbd>+<kbd>K</kbd>, <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>                                                                                                                                                                                                                                                   |
| Jump to tab or host                       | <kbd>Mod</kbd>+<kbd>J</kbd> (also <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>J</kbd> outside macOS)                                                                                                                                                                                                                              |
| Toggle side panel                         | <kbd>Mod</kbd>+<kbd>.</kbd>                                                                                                                                                                                                                                                                                                 |
| Show ports (the side panel's Ports view)  | none by default; set one under **Settings → Shortcuts**                                                                                                                                                                                                                                                                     |
| Settings (again: back to where you were)  | <kbd>Mod</kbd>+<kbd>,</kbd>                                                                                                                                                                                                                                                                                                 |
| Lock vault                                | <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd>                                                                                                                                                                                                                                                                                |
| Show or hide the quick terminal (desktop) | <kbd>Ctrl</kbd>+<kbd>Space</kbd> on Windows, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> on Linux, <kbd>⌃</kbd>+<kbd>⇧</kbd>+<kbd>Space</kbd> on macOS; it works in every app. Changed or reset to the default at the top of **Settings → Shortcuts** (see [Quick terminal](/guide/quick-terminal#choose-a-shortcut)) |

## Terminal

| Action                         | Windows / Linux                                                              | macOS                                                   |
| ------------------------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------- |
| Command history                | <kbd>Ctrl</kbd>+<kbd>R</kbd>                                                 | <kbd>⌃</kbd>+<kbd>R</kbd>                               |
| Show suggestions               | <kbd>Ctrl</kbd>+<kbd>Space</kbd>                                             | <kbd>⌃</kbd>+<kbd>Space</kbd>                           |
| Ask AI for a command           | <kbd>Ctrl</kbd>+<kbd>&#96;</kbd>                                             | <kbd>⌃</kbd>+<kbd>&#96;</kbd>                           |
| Command editor                 | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd>                                | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>E</kbd>                  |
| Previous / next command        | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd>                 | <kbd>⌘</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd>                |
| Copy last output               | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd>                                | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>O</kbd>                  |
| Select text by hint            | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd>                            | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>Space</kbd>              |
| Copy mode                      | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd>                                | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>X</kbd>                  |
| Search in terminal             | <kbd>Ctrl</kbd>+<kbd>F</kbd>                                                 | <kbd>⌘</kbd>+<kbd>F</kbd>                               |
| Bookmark the selected block    | <kbd>Ctrl</kbd>+<kbd>B</kbd>                                                 | <kbd>⌘</kbd>+<kbd>B</kbd>                               |
| Project explorer (at a prompt) | <kbd>Ctrl</kbd>+<kbd>B</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>\\</kbd> | <kbd>⌘</kbd>+<kbd>B</kbd>, <kbd>⌘</kbd>+<kbd>\\</kbd>   |
| Clear terminal                 | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd>                                | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>K</kbd>                  |
| Larger / smaller / reset text  | <kbd>Ctrl</kbd>+<kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd>                   | <kbd>⌘</kbd>+<kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd> |
| Copy selection                 | <kbd>Ctrl</kbd>+<kbd>C</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd>  | <kbd>⌘</kbd>+<kbd>C</kbd>                               |
| Paste                          | <kbd>Ctrl</kbd>+<kbd>V</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd>  | <kbd>⌘</kbd>+<kbd>V</kbd>                               |

While typing a command:

| Key                                                               | Action                                                                                                               |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| <kbd>Tab</kbd>                                                    | Insert the selected suggestion                                                                                       |
| <kbd>↑</kbd> / <kbd>↓</kbd>                                       | Choose a suggestion (while the list shows)                                                                           |
| <kbd>↑</kbd> at an empty prompt                                   | Put your last command on the prompt and open the command history ([more](/guide/prompt-and-history#command-history)) |
| <kbd>→</kbd> or <kbd>End</kbd>                                    | Accept the grey inline suggestion                                                                                    |
| <kbd>Ctrl</kbd>+<kbd>→</kbd> (<kbd>⌥</kbd>+<kbd>→</kbd> on macOS) | Accept its next word                                                                                                 |
| `# what you want` + <kbd>Enter</kbd>                              | Ask the local AI for a command                                                                                       |

macOS also has the usual line editing keys: <kbd>⌘</kbd>+<kbd>←</kbd>/<kbd>→</kbd> (start / end of line), <kbd>⌥</kbd>+<kbd>←</kbd>/<kbd>→</kbd> (previous / next word), <kbd>⌘</kbd>+<kbd>⌫</kbd> (delete to the start of the line) and <kbd>⌥</kbd>+<kbd>⌫</kbd> (delete a word).

Outside macOS, <kbd>Ctrl</kbd>+<kbd>C</kbd> works as in Windows Terminal: with text selected it copies it and clears the selection, so the next <kbd>Ctrl</kbd>+<kbd>C</kbd> goes to the program again (to interrupt it); without a selection it always goes to the program. A selection of only blank cells (a click that moved a little) does not count, so <kbd>Ctrl</kbd>+<kbd>C</kbd> still interrupts. On macOS <kbd>⌃</kbd>+<kbd>C</kbd> always interrupts. Pasting with <kbd>Ctrl</kbd>+<kbd>V</kbd> uses bracketed paste when the program supports it, so a pasted multi-line command does not run line by line. You can also enable **Copy on select** and **Right-click to paste** in **Settings → Terminal**.

On macOS, <kbd>⌥ Option</kbd> both types characters (many keyboard layouts keep `|`, `@`, `[`, `]`, `{`, `}`, `\` and `~` on it: <kbd>⌥</kbd>+<kbd>7</kbd> is `|` on a German keyboard) and works as Meta, the Alt of other systems (<kbd>⌥</kbd>+<kbd>B</kbd> / <kbd>⌥</kbd>+<kbd>F</kbd> move by word in the shell). **Settings → Terminal → Option key** decides:

- **Automatic** (the default): <kbd>⌥</kbd> types what your layout puts on it when that is an ASCII symbol or an accent to combine, and is Meta for everything else. A US layout puts `∫ ƒ ∂` there, so <kbd>⌥</kbd> stays Meta; a German one types `| @ [ ] { } \ ~`.
- **Types characters**: <kbd>⌥</kbd> always types, as in Terminal.app. Pick it for a layout that puts letters on <kbd>⌥</kbd> (such as Polish Pro).
- **Meta**: <kbd>⌥</kbd> is always Meta.
- **Left ⌥ is Meta** / **Right ⌥ is Meta**: that key is Meta, the other one types.

Whatever you choose, <kbd>⌥</kbd>+<kbd>←</kbd> / <kbd>⌥</kbd>+<kbd>→</kbd> move by word and <kbd>⌥</kbd>+<kbd>⌫</kbd> deletes a word, as in Terminal.app.

Accents typed with a dead key work as in any text field: <kbd>⌥</kbd>+<kbd>N</kbd> and then <kbd>N</kbd> types `ñ`, and followed by a key it does not combine with, both come out (<kbd>⌥</kbd>+<kbd>N</kbd>, <kbd>⇧</kbd>+<kbd>7</kbd> is `~/` on a German keyboard; <kbd>Space</kbd> types the accent alone).

On Windows and Linux, **Text-editor shortcuts** (on by default, in **Settings → Terminal**) make the command at the prompt edit like a text field:

| Key                                                                                                    | Action                                                           |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| <kbd>Ctrl</kbd>+<kbd>A</kbd>                                                                           | Select the command (everything in the terminal on an empty line) |
| <kbd>Shift</kbd>+<kbd>←</kbd>/<kbd>→</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>←</kbd>/<kbd>→</kbd> | Select by character or word                                      |
| <kbd>Shift</kbd>+<kbd>Home</kbd>/<kbd>End</kbd>                                                        | Select to the start or end of the command                        |
| Typing, <kbd>Backspace</kbd>, <kbd>Delete</kbd>                                                        | Replace or remove the selection                                  |
| <kbd>Ctrl</kbd>+<kbd>X</kbd> / <kbd>C</kbd> / <kbd>V</kbd>                                             | Cut, copy, or paste over the selection                           |
| <kbd>Esc</kbd>                                                                                         | Drop the selection                                               |
| <kbd>Ctrl</kbd>+<kbd>Backspace</kbd> / <kbd>Delete</kbd>                                               | Delete the previous or next word                                 |
| <kbd>Ctrl</kbd>+<kbd>←</kbd>/<kbd>→</kbd>                                                              | Move by word                                                     |
| <kbd>Shift</kbd>+<kbd>Enter</kbd>                                                                      | New line in the command (instead of running it)                  |
| Click in the command                                                                                   | Move the cursor there                                            |

<kbd>Shift</kbd>+<kbd>Enter</kbd> and clicks need shell integration (bash, zsh, fish or PowerShell; not cmd), and work on macOS too; see [Editing the command like text](/guide/autocomplete#edit-the-command-like-text). Text selected with the mouse inside the command works the same way. The keys work in every shell, cmd and PowerShell included, because Termwire turns them into plain key presses for the line at the prompt; full-screen programs (vim, tmux, less, …) still receive them unchanged. <kbd>Ctrl</kbd>+<kbd>Z</kbd> and <kbd>Ctrl</kbd>+<kbd>Y</kbd> keep their shell meaning (suspend, yank). Turn the setting off to get the shell's own meaning back for the others, such as <kbd>Ctrl</kbd>+<kbd>A</kbd> jumping to the start of the line in bash and zsh.

On macOS the command at the prompt always selects like a text field: <kbd>⇧</kbd>+<kbd>←</kbd>/<kbd>→</kbd> by character, <kbd>⌥</kbd>+<kbd>⇧</kbd>+<kbd>←</kbd>/<kbd>→</kbd> by word, and <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>←</kbd>/<kbd>→</kbd> or <kbd>⇧</kbd>+<kbd>Home</kbd>/<kbd>End</kbd> to the start or end of the command. Typing, <kbd>⌫</kbd> and <kbd>Delete</kbd> replace or remove the selection, <kbd>⌘</kbd>+<kbd>X</kbd> / <kbd>C</kbd> / <kbd>V</kbd> cut, copy or paste over it, and <kbd>Esc</kbd> drops it.

## Editor

In an [editor](./editor.md) pane (<kbd>Mod</kbd>+<kbd>W</kbd> closes the file there, and the pane closes with its last file, and <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> reopens the file closed last):

| Action                               | Windows / Linux                                                                                                            | macOS                                                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Save / save as / save all            | <kbd>Ctrl</kbd>+<kbd>S</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> / <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>S</kbd> | <kbd>⌘</kbd>+<kbd>S</kbd> / <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>S</kbd> / <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>S</kbd> |
| Go to file                           | <kbd>Ctrl</kbd>+<kbd>P</kbd>                                                                                               | <kbd>⌘</kbd>+<kbd>P</kbd>                                                                                   |
| New file                             | <kbd>Ctrl</kbd>+<kbd>N</kbd>                                                                                               | <kbd>⌘</kbd>+<kbd>N</kbd>                                                                                   |
| Open file…                           | <kbd>Ctrl</kbd>+<kbd>O</kbd>                                                                                               | Command palette                                                                                             |
| Toggle project explorer              | <kbd>Ctrl</kbd>+<kbd>B</kbd>                                                                                               | <kbd>⌘</kbd>+<kbd>B</kbd>                                                                                   |
| Show files (project explorer)        | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd>                                                                              | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>E</kbd>                                                                      |
| Find in files (project explorer)     | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>                                                                              | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>F</kbd>                                                                      |
| Show problems (project explorer)     | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>                                                                              | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>M</kbd>                                                                      |
| Source control (project explorer)    | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd>                                                                              | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>G</kbd>                                                                      |
| Commit (in the message box)          | <kbd>Ctrl</kbd>+<kbd>Enter</kbd>                                                                                           | <kbd>⌘</kbd>+<kbd>Enter</kbd>                                                                               |
| Split editor (the same file, right)  | <kbd>Ctrl</kbd>+<kbd>\\</kbd>                                                                                              | <kbd>⌘</kbd>+<kbd>\\</kbd>                                                                                  |
| Toggle Markdown preview or data tree | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd>                                                                              | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>V</kbd>                                                                      |
| Terminal beside the editor           | <kbd>Ctrl</kbd>+<kbd>&#96;</kbd>                                                                                           | <kbd>⌃</kbd>+<kbd>&#96;</kbd>                                                                               |
| Run file / selection in terminal     | <kbd>F5</kbd> / <kbd>Shift</kbd>+<kbd>F5</kbd>                                                                             | <kbd>F5</kbd> / <kbd>⇧</kbd>+<kbd>F5</kbd>                                                                  |
| Run task                             | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F5</kbd>                                                                             | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>F5</kbd>                                                                     |
| Ask AI (local AI)                    | <kbd>Ctrl</kbd>+<kbd>I</kbd>                                                                                               | <kbd>⌘</kbd>+<kbd>I</kbd>                                                                                   |
| Find usages                          | <kbd>Alt</kbd>+<kbd>F7</kbd>                                                                                               | <kbd>⌥</kbd>+<kbd>F7</kbd>                                                                                  |
| Rename (variable, function, class…)  | <kbd>F2</kbd>                                                                                                              | <kbd>F2</kbd>                                                                                               |

Inside a file, the editor's own keys apply as in VS Code: <kbd>F1</kbd> for its commands, <kbd>Mod</kbd>+<kbd>F</kbd> / <kbd>Mod</kbd>+<kbd>H</kbd> to find and replace, <kbd>Mod</kbd>+<kbd>D</kbd> for the next match, <kbd>Mod</kbd>+<kbd>G</kbd> (<kbd>Ctrl</kbd>+<kbd>G</kbd> on macOS) to go to a line, <kbd>F12</kbd> to go to the declaration (Termwire's own navigation, through the file's language server), <kbd>Mod</kbd>+<kbd>F12</kbd> to the implementation, <kbd>Ctrl</kbd>+<kbd>-</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>-</kbd> to go back and forward and <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>F</kbd> to format.

The app's shortcuts work in the editor too: <kbd>Mod</kbd>+<kbd>K</kbd> opens the command palette, and the tab, split and pane keys work as everywhere else. Where an app shortcut and the editor want the same key, the editor keeps the keys for editing text: <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> (select all matches, rather than lock), <kbd>Mod</kbd>+<kbd>.</kbd> (quick fix, rather than the side panel), on macOS <kbd>⌘</kbd>+<kbd>D</kbd> (next match, rather than split right) and <kbd>⌘</kbd>+<kbd>]</kbd> / <kbd>[</kbd> (indent / outdent, rather than the next / previous pane), and on Windows and Linux <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> (move lines) and <kbd>Alt</kbd>+<kbd>Shift</kbd>+arrows (copy lines, shrink / expand the selection). With [Vim key bindings](./editor.md#vim-key-bindings), Vim also keeps <kbd>Ctrl</kbd>+<kbd>R</kbd>, <kbd>O</kbd>, <kbd>I</kbd>, <kbd>V</kbd>, <kbd>D</kbd>, <kbd>U</kbd>, <kbd>F</kbd>, <kbd>B</kbd>, <kbd>E</kbd>, <kbd>Y</kbd>, <kbd>A</kbd>, <kbd>X</kbd> and <kbd>[</kbd>. With [IntelliJ key bindings](./editor.md#intellij-key-bindings), the editor keeps every key IntelliJ uses, such as <kbd>Mod</kbd>+<kbd>B</kbd> (go to declaration, rather than the project explorer), <kbd>Mod</kbd>+<kbd>P</kbd> (parameter info, rather than go to file) and, on Windows and Linux, <kbd>Ctrl</kbd>+<kbd>W</kbd> (extend the selection, rather than close the tab); those actions keep their keys outside the editor and stay in the command palette, and **Settings → Shortcuts** dims the keys the editor takes.

As <kbd>Mod</kbd>+<kbd>K</kbd> is the command palette, the editor has no <kbd>Mod</kbd>+<kbd>K</kbd> chords (such as VS Code's <kbd>Ctrl</kbd>+<kbd>K</kbd> <kbd>Ctrl</kbd>+<kbd>C</kbd>). Use <kbd>Mod</kbd>+<kbd>/</kbd> to comment or uncomment lines, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>[</kbd> / <kbd>]</kbd> (<kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>[</kbd> / <kbd>]</kbd> on macOS) to fold and unfold, **Fold all** and **Unfold all** in the command palette, and <kbd>F1</kbd> for the rest (format selection, trim trailing whitespace, fold levels…).

## Project explorer

<kbd>⌘</kbd>+<kbd>\\</kbd> (macOS) or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>\\</kbd> (Windows, Linux) shows or hides the [project explorer](./files.md) beside the terminal, and so does <kbd>Mod</kbd>+<kbd>B</kbd> in a terminal (when no block is selected; with one, it bookmarks the block), in an editor and in the panel itself. Showing or hiding it leaves the keyboard where it is, so you keep typing in the terminal or editor; <kbd>F6</kbd> or **Focus project explorer** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F6</kbd>, <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>F6</kbd> on macOS) moves the keyboard into it, and the editor's <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd> shows it with the keyboard in it, as in VS Code. In its tree the arrow keys move and expand folders, <kbd>Enter</kbd> opens a file in an editor beside the terminal, and <kbd>Esc</kbd> returns to the terminal. <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> (in a terminal, an editor or the panel) puts the keyboard in the search field above the files: <kbd>↓</kbd> moves into the results, <kbd>Enter</kbd> opens the first one, <kbd>Esc</kbd> clears the field and a second <kbd>Esc</kbd> returns to the terminal.

## File explorer

<kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>H</kbd> opens a [file explorer tab](./sftp.md) on this device (see the table above). With a file list focused (click an entry, or <kbd>Tab</kbd> to it):

| Key                                                           | Action                                          |
| ------------------------------------------------------------- | ----------------------------------------------- |
| <kbd>↑</kbd> / <kbd>↓</kbd>, <kbd>Home</kbd> / <kbd>End</kbd> | Move to the previous / next, first / last entry |
| <kbd>PgUp</kbd> / <kbd>PgDn</kbd>                             | Move by a page                                  |
| <kbd>Shift</kbd> + any of the above                           | Extend the selection                            |
| <kbd>Mod</kbd>+<kbd>A</kbd>                                   | Select all                                      |
| <kbd>Esc</kbd>                                                | Clear the selection (or cancel a drag)          |
| <kbd>Space</kbd> / <kbd>Mod</kbd>+<kbd>Space</kbd>            | Select the focused entry / add or remove it     |
| <kbd>Enter</kbd>                                              | Open the folder, or the file in the editor      |
| <kbd>Backspace</kbd>, <kbd>Alt</kbd>+<kbd>↑</kbd>             | Go to the parent folder                         |
| <kbd>F2</kbd>                                                 | Rename the focused entry                        |
| <kbd>Delete</kbd>                                             | Delete the selection (asks first)               |

With the mouse: <kbd>Mod</kbd>+click adds or removes an entry, <kbd>Shift</kbd>+click selects a range, and dragging moves or copies the selection (see [File explorer & SFTP](./sftp.md#drag-and-drop)).

## Split panes

| Action                                   | Windows / Linux                                                                                            | macOS                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Split right                              | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>, <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>=</kbd>                | <kbd>⌘</kbd>+<kbd>D</kbd>                                                     |
| Split down                               | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>, <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>-</kbd> | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>D</kbd>                                        |
| Focus the pane left, right, above, below | <kbd>Alt</kbd>+<kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd>                                         | <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> |
| Next / previous pane                     | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>→</kbd> / <kbd>←</kbd>                                                 | <kbd>⌘</kbd>+<kbd>]</kbd> / <kbd>[</kbd>                                      |
| Move the divider                         | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd>                        | <kbd>⌘</kbd>+<kbd>⌃</kbd>+<kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> |
| Maximize / restore a pane                | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Enter</kbd>                                                          | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>Enter</kbd>                                    |
| Close pane                               | <kbd>Ctrl</kbd>+<kbd>W</kbd> (in a split)                                                                  | <kbd>⌘</kbd>+<kbd>W</kbd> (in a split)                                        |
| Broadcast to all terminals of the split  | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd>                                                              | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>B</kbd>                                        |

Panes can be terminals, [file explorers](/guide/sftp#splitting) or [editors](/guide/editor#editor-panes); splitting a pane adds another of the same kind, and the pane menus have **Split right/down with terminal** or **…with file explorer** for the other kind. The keyboard goes with the focused pane: into the terminal, the editor's text or the file list, and the pane is outlined for a moment (the small accent triangle in its corner stays). The pane keys only act in a tab with several panes and where there is a pane in that direction: elsewhere <kbd>Alt</kbd>+arrows still reach the shell (for example for word movement) or the file list (<kbd>Alt</kbd>+<kbd>↑</kbd>, the parent folder). In an editor <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> move lines on Windows and Linux, so there use <kbd>Alt</kbd>+<kbd>←</kbd>/<kbd>→</kbd> or the next / previous pane keys. The divider keys move the nearest divider of the focused pane in the arrow's direction, 5% at a time. On a focused divider (<kbd>Tab</kbd> to it), the arrow keys move it too. See [Split panes](/guide/workspaces) for the mouse.

**Duplicate tab** has no shortcut by default; it is in the tab menu and the command palette.

**Reopen closed tab/pane** brings back what you closed last, where it was: a pane into its split, a split tab with its layout, a tab at its place in the tab bar. Press it again for the one before (up to 20). In an editor it reopens the file closed last first. See [Close and reopen tabs](/guide/terminal#close-and-reopen-tabs).

## Keyboard navigation

Everything in the window can be reached without the mouse.

| Action                                          | Windows / Linux                                                                       | macOS                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------ |
| Next / previous region of the window            | <kbd>F6</kbd> / <kbd>Shift</kbd>+<kbd>F6</kbd>                                        | <kbd>F6</kbd> / <kbd>⇧</kbd>+<kbd>F6</kbd> |
| Focus project explorer (opens it if hidden)     | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F6</kbd>                                        | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>F6</kbd>    |
| Move between tabs, list items, sections, cards  | <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd>, <kbd>Home</kbd> / <kbd>End</kbd> | the same                                   |
| Open the focused item's menu                    | <kbd>Shift</kbd>+<kbd>F10</kbd> or the menu key                                       | <kbd>⇧</kbd>+<kbd>F10</kbd>                |
| From the tab bar or side panel back to the pane | <kbd>Esc</kbd>                                                                        | <kbd>Esc</kbd>                             |

**Regions.** <kbd>F6</kbd> moves the keyboard to the next part of the window and <kbd>Shift</kbd>+<kbd>F6</kbd> to the previous one, as in VS Code and browsers: the tab bar, the project explorer, the tab's panes (the focused pane of a split: its terminal, editor or file list) and the terminal side panel; on the Home tab the navigation, the section and the host inspector. The region you land in is outlined for a moment, and the keyboard goes back to where it was in it. Function keys never go to the shell or to full-screen programs, so <kbd>F6</kbd> works from a terminal too. These keys can be changed under **Settings → Shortcuts → Keyboard navigation**.

**Tab bar.** Only the active tab is a <kbd>Tab</kbd> stop; <kbd>←</kbd>/<kbd>→</kbd>, <kbd>Home</kbd> and <kbd>End</kbd> move between the tabs without showing them, <kbd>Enter</kbd> or <kbd>Space</kbd> shows the focused tab with the keyboard in it, <kbd>Delete</kbd> closes it, <kbd>F2</kbd> renames it, <kbd>Shift</kbd>+<kbd>F10</kbd> opens its menu and <kbd>Esc</kbd> returns to the pane. The tabs of the files in an editor pane take <kbd>←</kbd>/<kbd>→</kbd>, <kbd>Enter</kbd>, <kbd>Delete</kbd> and <kbd>Shift</kbd>+<kbd>F10</kbd> too.

**Lists.** The project explorer's tree ([see above](#project-explorer)), the [file explorer's lists](#file-explorer), the Home tab's sections, the host and group cards (<kbd>↑</kbd>/<kbd>↓</kbd> to the card above or below, <kbd>Enter</kbd> connects, <kbd>Space</kbd> opens the inspector), the settings sections and the views of the project explorer and side panel take the arrow keys. <kbd>Tab</kbd> moves on to the next control as usual.

**The keyboard stays where you work.** Showing or hiding the project explorer or the side panel, from a key or from its button in the title bar, leaves the keyboard in the terminal or editor you were typing in. When the command palette, a dialog, a menu, a panel or Settings closes, the keyboard goes back to where it was (Settings' key closes it again and returns to the tab you came from). If nothing has the keyboard (after a click on the window's background, say), what you type goes to the focused pane.

## Mouse and touch

- **Middle-click** a tab to close it; **drag** tabs to reorder them, or onto a terminal or file explorer to [split it](/guide/workspaces#moving-panes); **right-click** a tab for more.
- **Drag** a pane by its header to move it; **double-click** a divider to make the panes equal.
- **Double-click** a tab to rename it, or the title bar to maximize or restore the window.
- **Click** a command's exit-status badge for its actions.
- **Double-click** a port-forwarding rule to start or stop it.
- <kbd>Mod</kbd>+click a link in the terminal to open it (you are asked first).
- <kbd>Ctrl</kbd>+scroll (also <kbd>⌘</kbd>+scroll on macOS) or a trackpad **pinch** makes the terminal's text larger or smaller, like <kbd>Mod</kbd>+<kbd>=</kbd> and <kbd>Mod</kbd>+<kbd>-</kbd>.
