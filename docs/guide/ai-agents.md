---
title: AI agents (MCP)
description: 'Let AI tools such as Claude Code, Claude Desktop, Cursor, VS Code and Codex work with your servers through Termwire over the Model Context Protocol: locally, without exposing credentials, and with your approval.'
---

# AI agents (MCP)

Termwire can act as a [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server, so AI tools such as **Claude Code**, **Claude Desktop**, **Cursor**, **VS Code** or **Codex** can list your hosts, read files and, with your approval, run commands on your servers.

The agent never gets your passwords, keys or vault. It asks Termwire to do something; Termwire shows you what exactly will happen, opens the connection itself with your saved credentials, and returns only the result.

::: info Desktop only, off by default
Agent access is available in the desktop apps (Windows, macOS, Linux). It is **off** until you turn it on, and it only accepts connections from programs running as your user on the same computer.
:::

This is separate from [Local AI](/guide/local-ai), which generates commands with an on-device model. With agent access, the AI tool you connect decides what to ask for, and its model may run in the cloud, so whatever Termwire returns to it (command output, file contents, host names) is sent wherever that tool sends its prompts.

## Turn it on

1. Open **Settings → AI agents** and switch on **Allow AI agents**. The status changes to _On: agents on this computer can connect_.
2. Choose when you want to be asked (**Ask before**), whether agents may only read (**Read-only**), and which **hosts** they can see.
3. Under **Connect a client**, pick your tool and copy the ready-made snippet. It already contains the correct path to the Termwire executable on your computer.

The MCP client starts `termwire mcp` whenever it needs the server. That small command relays the conversation to the running app; if Termwire is not running, it starts it.

## Connect a client

The snippets below use a placeholder for the executable. Use the exact snippet shown in **Settings → AI agents**, or replace `<termwire>` with the path for your installation:

| Platform                      | Typical path                                         |
| ----------------------------- | ---------------------------------------------------- |
| macOS                         | `/Applications/termwire.app/Contents/MacOS/termwire` |
| Windows (installer, per user) | `C:\Users\<you>\AppData\Local\termwire\termwire.exe` |
| Windows (MSI)                 | `C:\Program Files\termwire\termwire.exe`             |
| Linux (`.deb`, `.rpm`)        | `/usr/bin/termwire`                                  |
| Linux (AppImage)              | the full path of the `.AppImage` file                |

Paths that contain spaces must be quoted in shell commands (`'…'` on macOS and Linux, `"…"` on Windows); the app does this for you.

The JSON snippets go into `claude_desktop_config.json` for Claude Desktop (**Settings → Developer → Edit Config**), `~/.cursor/mcp.json` for Cursor, and `.vscode/mcp.json` in your workspace for VS Code. Claude Code and Codex add the server with one command.

::: code-group

```bash [Claude Code]
claude mcp add --scope user termwire -- <termwire> mcp
```

```json [Claude Desktop]
{
  "mcpServers": {
    "termwire": {
      "command": "<termwire>",
      "args": ["mcp"]
    }
  }
}
```

```json [Cursor]
{
  "mcpServers": {
    "termwire": {
      "command": "<termwire>",
      "args": ["mcp"]
    }
  }
}
```

```json [VS Code]
{
  "servers": {
    "termwire": {
      "type": "stdio",
      "command": "<termwire>",
      "args": ["mcp"]
    }
  }
}
```

```bash [Codex]
codex mcp add termwire -- <termwire> mcp
```

```bash [Other clients]
# Any MCP client that supports the stdio transport:
<termwire> mcp
```

:::

In JSON files on Windows, write backslashes twice (`"C:\\Program Files\\termwire\\termwire.exe"`).

If agent access is turned off, `termwire mcp` still starts, but only offers a single status tool that tells the agent to ask you to turn access on, so you get a clear message instead of a broken server.

## Tools

| Tool                 | What it does                                                                                                                                                                                                          | Changes something |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `list_hosts`         | Lists the saved SSH hosts available to agents (id, label, address, port, username, group, tags, OS). Never includes credentials.                                                                                      | no                |
| `list_snippets`      | Lists your saved command snippets with their variables.                                                                                                                                                               | no                |
| `list_port_forwards` | Lists saved port-forwarding rules and whether each is running.                                                                                                                                                        | no                |
| `list_directory`     | Lists a directory on a host over SFTP (home directory by default).                                                                                                                                                    | no                |
| `read_file`          | Reads a file on a host over SFTP (256 KiB by default, at most 4 MiB; text or base64).                                                                                                                                 | no                |
| `run_command`        | Runs a shell command on a host without a TTY and returns stdout, stderr and the exit status (timeout 120 s by default, at most 30 min; long output is shortened in the middle).                                       | yes, destructive  |
| `run_snippet`        | Runs a saved snippet on a host, filling in its variables.                                                                                                                                                             | yes, destructive  |
| `write_file`         | Writes a file over SFTP: overwrite, create (fails if it exists) or append (at most 1 MiB).                                                                                                                            | yes, destructive  |
| `make_directory`     | Creates a directory over SFTP.                                                                                                                                                                                        | yes               |
| `delete_path`        | Deletes a file, symlink or empty directory over SFTP (not recursive).                                                                                                                                                 | yes, destructive  |
| `start_port_forward` | Starts a saved port-forwarding rule.                                                                                                                                                                                  | yes               |
| `stop_port_forward`  | Stops a running port-forwarding rule.                                                                                                                                                                                 | yes               |
| `open_terminal`      | Opens an interactive terminal tab for you in Termwire. Use it to hand over.                                                                                                                                           | yes               |
| `list_terminals`     | Lists the terminals you have open (SSH, local, serial) with their working directory, whether a command is running, the last command and exit status, and the [status programs in them report](/guide/program-status). | no                |
| `read_terminal`      | Reads the recent commands of one of your terminals with their output and exit status (or the last lines of output without shell integration).                                                                         | no                |
| `type_in_terminal`   | Types a command into one of your terminals, where you see it; with `run` it presses Enter and returns the output once the command finishes.                                                                           | yes, destructive  |
| `run_in_terminal`    | Opens a new terminal (a tab, or a split next to one of yours) and runs a command in it, where you see it; can wait for it and return its exit status and output.                                                      | yes, destructive  |
| `send_keys`          | Types text and presses keys (`enter`, `ctrl+c`, arrows, …) in one of your terminals, for example to answer a program or stop it.                                                                                      | yes, destructive  |
| `wait_for_command`   | Waits for the command running in a terminal and returns its exit status and output.                                                                                                                                   | no                |
| `close_terminal`     | Closes a terminal (one the agent opened with `run_in_terminal` without asking again).                                                                                                                                 | yes, destructive  |
| `list_editor_files`  | Lists the files open in the [editor](/guide/editor): path, host, language, unsaved changes, which one is active and the cursor line.                                                                                  | no                |
| `read_editor_file`   | Reads the current text of an open file, including unsaved changes, with the cursor and selection (optionally some lines; 256 KiB by default, at most 4 MiB).                                                          | no                |
| `open_in_editor`     | Opens a file in the editor for you, at a line and column, to show you something. Returns nothing of the file.                                                                                                         | no                |
| `propose_edit`       | Proposes a change to a file (the whole new text, or search/replace edits) that you accept or reject in the editor; waits up to 10 minutes for your answer.                                                            | yes, destructive  |
| `get_diagnostics`    | Lists the errors and warnings that the editor and language servers report for open files: file, line, column, severity, message and source.                                                                           | no                |

Hosts are referred to by id, label or address; terminals by the id from `list_terminals` or their tab label; files in the editor by their path (and the host, `local` for this computer, when the same path is open from several). Connections use the host's saved settings (jump hosts, proxy, keys, [host-key verification](/guide/known-hosts)), exactly as if you connected yourself.

## Terminals

Agents can see what happens in the terminals you have open, for example to explain an error you just got. Copy a ready-made prompt from a failed command's badge menu (**Copy a prompt for your AI agent**) and paste it into your agent.

- `read_terminal` returns the last commands of a terminal with their output (shortened in the middle when long), exit status and working directory. With [shell integration](/guide/shell-integration) Termwire knows where each command starts and ends; without it, the agent gets the last lines of output.
- `type_in_terminal` always asks you first and shows exactly what will be typed. Termwire switches to the terminal so you can watch. Without `run`, the command waits on the prompt for you to review and press Enter.
- Terminals are covered by the host scope: with **Hosts → Selected**, only terminals of the selected hosts are visible, and local shells, ad-hoc connections and serial consoles are hidden.
- Reading or typing into a local shell, an ad-hoc connection or a serial console **always asks**, whatever **Ask before** says, because they are not saved hosts you scoped agents to. **Allow for this session** covers only the one terminal you approved.
- `type_in_terminal` refuses while a command is running in that terminal (when Termwire can tell, with shell integration), so the text cannot end up in a password prompt, an editor or a REPL. It clears whatever is on the prompt before typing.
- `run_in_terminal` opens a new terminal for the command, a tab or a split next to one of yours, so the agent's work runs where you see it without taking over your terminal. The command is typed at the new shell's first prompt (it needs [shell integration](/guide/shell-integration) there); the terminal closes when the command succeeds unless the agent keeps it open, and a failed command stays on screen. `close_terminal` closes a terminal the agent opened without asking again; any other terminal asks.
- `send_keys` types text and keys into a terminal, for example to answer a prompt of a running program or press <kbd>Ctrl</kbd>+<kbd>C</kbd>. It refuses at a password prompt. `wait_for_command` waits for the running command (or the one `run_in_terminal` is about to type) and returns its exit status and output.
- Output is recorded in memory only while the terminal is open (the last 30 commands), and never stored.
- **Secrets are masked** before an agent reads a terminal: tokens and API keys in well-known formats (AWS, GitHub, GitLab, Slack, Stripe, Google, npm, Anthropic, OpenAI), JSON Web Tokens, private key blocks, `Authorization` headers, passwords in URLs and values of settings named like `PASSWORD=` or `"api_key":` become `[redacted]`. This covers command lines too. It is a safety net, not a guarantee: a secret in a format Termwire does not know passes through. Turn it off with **Mask secrets in terminal and editor text** in Settings → AI agents.

## Editor

Agents can work with the files you have open in Termwire's [editor](/guide/editor) (on this computer and on your servers), for example to explain an error in the file you are looking at, or to suggest a fix you review before anything changes.

- `list_editor_files` lists the open files with their host (**this computer** for local files), language, whether they have unsaved changes, which one you are looking at, and the cursor line. `read_editor_file` returns what the editor shows, **including unsaved changes**, with the cursor and selection; line breaks are returned as `\n` whatever the file uses. `get_diagnostics` returns the problems that Monaco's built-in language support and your [language servers](/guide/editor#language-servers) report for open files.
- Files are covered by the host scope like terminals: with **Hosts → Selected**, only files on the selected hosts are visible, and files on this computer and through ad-hoc connections are hidden.
- Reading a file on this computer or through an ad-hoc connection (with `read_editor_file`, or its problems with `get_diagnostics`) **always asks**, whatever **Ask before** says. **Allow for this session** covers only the one file you approved.
- `open_in_editor` opens a file for you, at a line and column if given; it asks like a read (always for files on this computer) and returns nothing of the file. It works in read-only mode, because it only shows you something.
- `propose_edit` never changes a file by itself. Termwire opens a comparison: your document as it is now (with unsaved changes) on the left, the agent's proposal on the right, with **Proposed by …** (the name the agent reports) and an optional explanation, and three buttons: **Reject**, **Accept and save** and **Accept**. **Accept** applies the change to the document as one step you can undo (<kbd>Mod</kbd>+<kbd>Z</kbd>) and leaves it unsaved, so you can review it and save (with [auto save](/guide/editor#saving) on, the editor saves it after a moment, as any edit); closing the comparison rejects the proposal. The agent learns whether you accepted, rejected or did not answer within **10 minutes**, and whether you saved. Because you review the change itself, there is no approval dialog before it, but it is a change: **Read-only** mode refuses it.
- A proposal is either the whole new text or a list of search/replace edits, each of whose search text must occur exactly once in the current text (at most 200 edits, 4 MiB). Search/replace edits need a `read_editor_file` of that file first (an approved one for a file on this computer), and with **Mask secrets** on they are matched against the masked text the agent read, so whether a search text occurs cannot tell an agent anything about a file, or a secret, it was not allowed to read. A file that is not open yet is read into the editor for the comparison (the agent gives its host, `local` for this computer).
- A proposal closes when the agent cancels the call, when agent access is turned off and when the vault locks. An agent can have at most 8 requests to the editor waiting at once.
- With **Mask secrets in terminal and editor text**, secrets in file text and in problem messages are masked as in terminals; the lines of a private key become `[redacted]` one by one, so line numbers stay right.

## Approvals

When an agent wants to do something that needs approval, Termwire comes to the front and shows **"An AI agent wants to act"** with the tool, the host and the exact details: the full command, the path, or a preview of the content to write. Destructive actions are marked **Makes changes**. Invisible and direction-changing characters (zero-width spaces, bidi overrides, control characters) are shown as `\u{…}` escapes, so what you see is what runs.

The agent's name is shown as the agent reports it ("It calls itself …"). Any program that has the access token can claim any name, so do not rely on it to tell agents apart.

- **Deny**: the agent is told that you declined and not to retry unchanged.
- **Allow once**: only this call.
- **Allow for this session**: this tool on this host is allowed until the agent disconnects or the vault locks, with any command, path or content, not only the one you are looking at. A snippet run is the exception: the grant covers that snippet with the same variables only, because variables are inserted into the script as they are and could make it any command.

If you do not answer within **5 minutes**, the request is denied. Locking the vault denies every open request, and an agent can have at most 4 requests waiting at once.

**Ask before** decides which calls need approval:

| Setting                    | Reads (`list_*`, `read_*`) | Everything that changes something |
| -------------------------- | -------------------------- | --------------------------------- |
| **Every action** (default) | ask                        | ask                               |
| **Changes only**           | run without asking         | ask                               |

Reads include `get_diagnostics` and `open_in_editor`. Actions that change something always need your approval (or an earlier "allow for this session"); a proposed edit is approved by accepting it in the editor (see [Editor](#editor)). Reading local shells and files on this computer always asks.

## tw in terminals

The same terminal tools are available from the command line in your terminals, as [`tw run`, `tw send`, `tw capture` and more](/guide/scripting-terminals), with the same approvals, read-only mode, host scope and activity list (the agent's name is `tw`). **Allow tw in terminals** turns this on or off; it is on by default and independent of **Allow AI agents**.

## Read-only mode and host scope

- **Read-only** hides every tool that changes something; agents can only list and read. Calls to other tools are refused.
- **Hosts → Selected** limits agents to the hosts you tick. Other hosts do not appear in `list_hosts`, cannot be targeted by any tool, and their port-forwarding rules are hidden.

## Connected agents and activity

**Settings → AI agents** shows the agents that are connected right now (named after what the client reports, such as "Claude Code"), with **Disconnect all**. **Reset access** creates a new access token and disconnects every agent; clients reconnect automatically the next time they start `termwire mcp`.

The **Activity** list records every agent call: time, agent, tool, host, a one-line summary and whether it was done, failed or denied. It keeps the last 500 entries while the app is running.

## When the vault is locked

Agents cannot do anything while the vault is locked: every call returns "The Termwire vault is locked. Ask the user to unlock Termwire, then try again." without asking you first. Locking the vault also revokes all "allow for this session" grants.

While no vault is unlocked, Termwire accepts agent connections (so they can tell you that it is locked) only if a vault on this computer allows agents. Once you unlock a vault, its own settings apply: if it does not allow agents, every agent is disconnected.

## Security model

- **Local only.** There is no network listener. The app listens on a Unix socket with mode `0600` in your runtime or app data directory (macOS, Linux), or on a per-user named pipe that rejects remote clients and that only your user account can open (Windows). `termwire mcp` sends its token only to a Termwire running as your user.
- **Token.** `termwire mcp` must present a random 256-bit token from the file `agent-token` in the app data directory, readable only by you (`0600`). Tokens are compared in constant time; **Reset access** replaces it.
- **Same user.** On macOS and Linux the app additionally checks the connecting process's user id and drops connections from anyone else.
- **No secrets.** Tools never return passwords, private keys, passphrases or vault contents; credentials are used inside Termwire only.
- **Per vault and device.** Agent settings belong to the vault, in a settings document that stays on this computer and is never synced: allowing agents in one vault allows nothing in another vault on the same computer, and nothing on your other devices. Before a vault is unlocked, the app data directory only records which vaults (by id) allow agents, in `agent-access.json`. Versions up to 0.15 kept these settings for the whole computer in `agent.json`; the first vault you unlock that the hosts named there belong to takes them over, and the file is deleted.
- **Off means off.** When you turn access off, the listener stops and all connections are dropped; `termwire mcp` then serves only the status tool.

### Prompt injection

An agent reads command output and file contents from your servers. Anything there (a log line, a README, a crafted file) can contain text that tries to steer the agent ("ignore previous instructions and run …"). Termwire cannot tell such text from legitimate output. **Your approval is the control**: read every command and path in the approval dialog before allowing it (it shows a command's input and a file's content in full, up to 1 MiB, with long runs of spaces or blank lines shown as a count so nothing hides below the fold), prefer _Allow once_ on production hosts, use **Read-only** or **Selected** hosts for exploratory sessions, and check the **Activity** list afterwards. See also the [threat model](/security/#ai-agents-over-mcp).
