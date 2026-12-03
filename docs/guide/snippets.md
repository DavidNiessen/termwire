---
title: Snippets
description: Save commands and scripts you use often, with variables, organize them in packages, and run them in a tab, on many hosts at once, after login or from autocomplete.
---

# Snippets

A **snippet** is a saved command or multi-line script with a description, for example _Restart the web server_. Save the commands you type again and again, or the ones you can never remember, and run them with a click — in the tab you are in, or on many hosts at once.

Snippets live in the vault (and therefore [sync](/guide/sync)), and can be grouped into **packages**. <kbd>Mod</kbd> is <kbd>⌘</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Create a snippet

- Open **Snippets** and choose **New snippet**.
- Or, from a command you just ran, choose **Save as snippet…** in its [block menu](/guide/command-blocks#block-menu): the snippet editor opens with the command filled in.

### Variables

Use placeholders for values that change between runs:

| Syntax             | Meaning                              |
| ------------------ | ------------------------------------ |
| `{{name}}`         | Asked for before the snippet runs    |
| `{{name:default}}` | Asked for, pre-filled with `default` |

Variable names start with a letter or underscore and contain letters, digits and underscores. The same variable may appear several times; you are asked once.

```bash
sudo systemctl restart {{service:nginx}}
journalctl -u {{service:nginx}} --since "{{since:10 min ago}}" --no-pager
```

### Packages

**New package** groups snippets, for example by project or by team; choose a snippet's **Package** in its editor. The packages show as chips at the top of the Snippets screen: click one to see only its snippets (**All** shows every snippet), and right-click it to **Rename package** or **Delete package**. Deleting a package keeps its snippets, which then no longer belong to a package.

## Run a snippet

### In the terminal you are in

Open the terminal side panel (<kbd>Mod</kbd>+<kbd>.</kbd>) on **Snippets**:

- **Run** types the snippet into the current tab and presses Enter (double-click does the same);
- **Paste** types it without pressing Enter, so you can review or edit it first;
- **All tabs** runs it in every connected terminal tab.

The command palette (<kbd>Mod</kbd>+<kbd>K</kbd>) can also run a snippet in the current tab. Snippets whose variables have no default must be run from the Snippets screen, where you can fill them in.

Snippets are also offered by [autocomplete](/guide/autocomplete) while you type at the prompt, and a [trigger](/guide/terminal#triggers) can offer one when a line of output matches.

### From the Snippets screen

**Run** asks for the variables and the **target hosts**. Each target gets a new terminal tab that logs in and runs the script. The snippet's run counter goes up, so your most-used commands are easy to spot.

### Running on several hosts

Choose several target hosts in the **Run** dialog to execute the same snippet everywhere, each in its own tab, or use **All tabs** for sessions that are already open.

For interactive work across many machines, see also [broadcast in split panes](/guide/workspaces#broadcast); for checked, multi-step procedures, use [runbooks](/guide/runbooks).

## Run a snippet after login

Set a **startup snippet** on a host or group (SSH options) to run it automatically after login — for example `tmux new -A -s main`.

## Related

- [Command history](/guide/prompt-and-history#command-history): the commands you ran, per host, at the prompt with <kbd>↑</kbd> or <kbd>Ctrl</kbd>+<kbd>R</kbd>, and in the side panel under **History**.
- [Autocomplete](/guide/autocomplete): Termwire's deterministic (non-AI) completion, which suggests your snippets along with installed commands, files and history.
- [Risk ratings](/guide/terminal#risk-ratings): how Termwire rates risky commands before you paste or run them.
- [Runbooks](/guide/runbooks): steps with checks and confirmations, run on many hosts in lockstep.
