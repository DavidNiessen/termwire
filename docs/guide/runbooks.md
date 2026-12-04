---
title: Runbooks
description: Chain commands into steps with variables, checks and confirmations, run them on many hosts at once and keep a log of every run.
---

# Runbooks

A **runbook** is an ordered list of steps that Termwire runs on one or many hosts: a deploy, a patch round, a certificate renewal, a health check of the whole fleet. Unlike a [snippet](/guide/snippets), each step is checked: a step that fails takes its host out of the run, and you see live, host by host, what succeeded.

Runbooks live in the encrypted vault and [sync](/guide/sync) like your hosts and snippets.

## Create a runbook

1. Open **Runbooks** in the vault (or search for it in the command palette) and choose **New runbook**.
2. **Add step** for each step: each has a name and a script.
3. Set the [step options](#step-options) you need, and reorder steps with the arrows. A runbook needs at least one step.

## Steps

Each step has a name and a script. Like [snippets](/guide/snippets#variables), scripts can contain `{{name}}` and `{{name:default}}` placeholders; you are asked for every variable of the runbook once, before it runs, and a default given in any step applies to all of them.

```bash
cd /srv/app && git pull --ff-only origin {{branch:main}}
```

### Step options

For every step you can also set:

| Option                   | What it does                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------- |
| **Expected output**      | The step only succeeds if its output contains this text, e.g. `active (running)` or `"ok"`     |
| **Timeout in seconds**   | Seconds before the step is given up and counts as failed (10 minutes by default)               |
| **Ask before this step** | The run pauses before this step until you choose **Continue** or **Stop**, once for every host |
| **Continue on error**    | A failure of this step does not take the host out of the run                                   |

## Run a runbook

**Run** asks for the variables, shows every step with the values filled in, and lets you pick the target hosts. The hosts of the last run are selected again.

Termwire then connects to all hosts at once and runs the runbook **in lockstep**: step 1 on every host, then step 2 on every host, and so on.

The run window shows a grid of hosts and steps that updates live: **Pending**, **Waiting**, **Running**, **Succeeded**, **Failed**, **Skipped** or **Stopped**. Choose a cell to see the step's output, exit status and why it failed or was skipped.

### When a step fails

- A step succeeds when its script exits with status 0 and, if set, its output contains the expected text.
- When a step fails on a host, that host leaves the run and its remaining steps are **skipped**, unless the step continues on errors. The other hosts carry on.
- A host that cannot be reached is skipped entirely, with the reason.
- **Stop** ends the run at once: running steps are abandoned and the rest are skipped. Locking the vault stops every run.

::: warning Steps run without a terminal
Each step runs like `ssh host 'script'`, with the login shell of the server but no terminal. Programs that ask for input fail instead of waiting: use `sudo -n` with passwordless sudo rules, `apt-get -y` and similar non-interactive options. Host keys, passwords and security keys are asked for as usual when Termwire connects.
:::

## Past runs

**History** lists the past runs of a runbook with their result. Open a run to see the same grid and output as while it ran, or delete it.

Run logs are kept in the vault **on the device that ran them** and are not synced; Termwire keeps the last 20 runs of each runbook, and up to 64 KiB of output per step and host (the end of it, where errors usually are). Escape sequences and invisible characters are removed from the output. Deleting a runbook deletes its runs.

## Runbooks or broadcast?

Runbooks are for repeatable, checked procedures. For interactive work on several machines at once, use [broadcast input in split panes](/guide/workspaces#broadcast); to run a single command in terminal tabs, use [snippets](/guide/snippets#running-on-several-hosts).

See also: [Snippets](/guide/snippets) · [Split panes](/guide/workspaces) · [Sync](/guide/sync)
