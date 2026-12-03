---
title: Importing
description: Import hosts, groups, keys, port forwards and known hosts from OpenSSH, PuTTY, MobaXterm, SecureCRT and CSV files.
---

# Importing

Already have your servers set up in another SSH client or in `~/.ssh/config`? Import them instead of typing them in again. Termwire reads OpenSSH, PuTTY, MobaXterm, SecureCRT and CSV files and turns them into hosts, groups, keys, port forwards and known hosts.

## Import a file

1. **Hosts → Import → File.** (With no hosts yet, the empty **Hosts** view offers **Import** too.)
2. Choose a file — `~/.ssh/config` is offered automatically when it exists. Termwire **detects the format** (UTF-8 or UTF-16 with BOM).
3. Read the summary — hosts, groups, keys and known hosts imported, plus any warnings — and you are done.

Imports add to your vault; within one import, hosts are de-duplicated by address, port and username. To import both your hosts and the keys you trust, import `~/.ssh/config` and then `~/.ssh/known_hosts`.

## Supported formats

| Source                | What to choose                                         | What is imported                                                                                      |
| --------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| OpenSSH `ssh_config`  | `~/.ssh/config` (offered automatically when it exists) | Hosts, `Include`d files, `Host *` defaults as a group, `ProxyJump`, forwards, `IdentityFile` keys     |
| OpenSSH `known_hosts` | `~/.ssh/known_hosts`                                   | Trusted host keys, including hashed entries, `@cert-authority` and `@revoked` (see below)             |
| PuTTY                 | A registry export (see below)                          | SSH and Telnet sessions, tunnels, `.ppk` keys, SOCKS5/HTTP proxies, SSH proxy as jump host, host keys |
| MobaXterm             | `.mobaconf` or `.mxtsession`                           | SSH and Telnet bookmarks, folders as nested groups, private key paths                                 |
| SecureCRT             | XML export (_File → Export Settings_)                  | SSH2 and Telnet sessions, folders as nested groups, identity files                                    |
| CSV                   | A spreadsheet export                                   | Hosts with label, address, port, user, password, group path, tags and protocol                        |

### OpenSSH config

Each concrete `Host` alias becomes a host, with its settings computed the way `ssh -G` does (first value wins, `IdentityFile` and forwards accumulate). Termwire reads `HostName`, `User`, `Port`, `IdentityFile`, `ProxyJump`, `ForwardAgent`, `ForwardX11`, `LocalForward`, `RemoteForward`, `DynamicForward`, `SetEnv` (as environment variables), `ServerAliveInterval` (keepalive), `Compression`, `ConnectTimeout` and `StrictHostKeyChecking` (`accept-new` and `no` are imported as ask, with a warning). Options that apply to _every_ host (`Host *`, `Match all`, top-level options) go into one shared group, so they are [inherited](/concepts/groups-and-inheritance) exactly like before. Other wildcard blocks such as `Host *.prod.example.com` are applied to the matching hosts.

Not supported, with a warning: `Match` blocks other than `Match all`, `ProxyCommand` and `SendEnv` (it forwards local variables; use `SetEnv` instead).

Private keys referenced by `IdentityFile` are read and stored encrypted in the vault; encrypted keys stay encrypted and ask for their passphrase on first use.

### OpenSSH known_hosts

A `known_hosts` file lists the host keys you trust, so importing it fills [Known hosts](/guide/known-hosts) and does not create hosts: it holds no user names or aliases and usually no ports, often has several lines for one machine (its name and each address), and with `HashKnownHosts yes` (the default on Debian and Ubuntu) the names cannot be read at all. To add your hosts, import `~/.ssh/config` as well.

Plain names, `[host]:port`, hashed `|1|…` entries, `!` negations and the `@cert-authority` and `@revoked` markers are imported. So an imported file cannot trust a key or CA for hosts it does not name, wildcards are only imported when they stay inside one domain (`*.example.com`, where the last two labels are literal) or one IPv4 range (`10.0.*`, where the first two octets are literal). Entries with broader patterns, such as `*`, `*.com` or `[*]:2222`, are skipped with a warning. `@revoked` entries only block keys, so they are imported with any pattern. See [Known hosts](/guide/known-hosts).

### PuTTY

Export your sessions on Windows with:

```powershell
reg export HKCU\Software\SimonTatham\PuTTY putty.reg
```

`PortForwardings` (for example `L8080=localhost:80,R2222=localhost:22,D1080`) become [port-forwarding rules](/guide/port-forwarding), PuTTY's cached `SshHostKeys` become known hosts (entries whose host name contains `*`, `?`, `!`, `[` or `]` are skipped with a warning: PuTTY treats these literally, but in Termwire they would be patterns), and a proxy password becomes an encrypted vault secret.

### MobaXterm and SecureCRT

Folders become nested groups. Passwords stored by these programs are encrypted with their own master passwords and **cannot** be imported — the summary tells you how many were skipped. MobaXterm's SSH gateway (jump host) settings are not imported; add jump hosts afterwards.

### CSV

The first row is a header; columns are matched by name in any order and only `address` is required:

```text
label,address,port,username,password,group,tags,protocol
web-01,10.0.1.11,22,deploy,,Prod/EU,web;nginx,ssh
switch-core,10.0.0.2,23,admin,,Network,cisco,telnet
```

- `group` is a path nested with `/`, `tags` are separated by `;`,
- `protocol` is `ssh` (default), `telnet` or `mosh`,
- passwords are stored as encrypted vault secrets.

## Safety

Import files are treated as untrusted input: files over 16 MiB are rejected, nesting and `Include` depth are bounded, malformed entries are skipped with a warning (which never contains secret values), and every imported host, group and forward is validated before it is stored.

## From the cloud

To keep a group in sync with your AWS, DigitalOcean or Azure account instead of importing once, see [Cloud inventory](/guide/cloud-inventory).

**See also:** [Hosts & groups](/guide/hosts-and-groups) · [Known hosts](/guide/known-hosts) · [SSH keys](/guide/keys)
