---
title: Groups & inheritance
description: Nestable groups whose settings are inherited per setting by every host below them, with overrides at any level.
---

# Groups & inheritance

Termwire organizes hosts in **groups**. Groups can be nested (for example `Production › EU › Web`), and — unlike plain folders — they carry **settings** that apply to every host and subgroup below them. Set the user name, key or jump host once on a group, and every host in it uses them.

## Put a setting on a group

1. In **Hosts**, click a group once to open its settings (double-click opens the group).
2. Fill in the settings all its hosts should share — for example a **Username**, an identity, **Jump hosts** or **Keepalive interval**.
3. The group's details say how many hosts the settings apply to: "Settings below apply to N hosts in this group and its subgroups unless they override them."

To move hosts into the group, drag them onto it or set their **Parent group** — see [Hosts & groups](/guide/hosts-and-groups#organize-with-groups).

## Override a setting on one host

Open the host and fill in the field. The host's own value wins; every other setting is still inherited. Empty a text field (or choose **Inherited** in a list) to inherit again. A switch you have turned on or off on the host keeps that value.

For a host that is in a group, empty fields show **Inherited** as a placeholder: the value comes from the closest group that sets it, or from the built-in default.

## How inheritance works

Every host and every group has a _sparse_ configuration: it only stores the settings you actually changed at that level. When you connect, Termwire resolves each setting **individually** by walking up from the host:

1. If the host sets the value, use it.
2. Otherwise use the value from the closest parent group that sets it.
3. Otherwise use the built-in default.

```text
Production            username = deploy, jump host = bastion-prod, keepalive = 30 s
└── EU                port = 2222
    └── Web           agent forwarding = on
        ├── web-01    (no overrides)  →  deploy@web-01:2222 via bastion-prod, agent forwarding
        └── web-02    username = admin →  admin@web-02:2222 via bastion-prod, agent forwarding
```

Because inheritance is per setting, `web-02` can override only the username and still inherit the port, the jump host and agent forwarding.

## What can be inherited

Everything in the host editor that describes _how_ to connect:

- **SSH**: port, credentials (an [identity](/concepts/identities-and-keychain) or inline username, password and keys), jump hosts, proxy, agent forwarding, X11 forwarding, post-quantum key exchange, legacy algorithms, compression, strict host key checking, keepalive interval, startup snippet and environment variables.
- **Integration**: shell integration (ask, on or off).
- **Mosh**: **Use Mosh** and the server command.
- **Telnet**: **Enable Telnet** and the port.

The address, label, tags, notes and favorite flag belong to each host.

Settings that have no field in the editor are inherited the same way when they come from an import: for example a **connect timeout** (`ConnectTimeout` in an imported `~/.ssh/config`) or a Telnet username.

::: info Terminal appearance is per host
**Terminal theme** and **Font size** (in the **Appearance** card) are applied from the host's own settings. The group editor shows the same fields, but a theme or font size set on a group is not passed on to its hosts' terminals: set them on each host, or for every terminal in **Settings → Appearance → Terminal**.
:::

## Defaults

| Setting                    | Default                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| SSH port                   | 22                                                                                                |
| Telnet port                | 23                                                                                                |
| Keepalive                  | 30 seconds                                                                                        |
| Connect timeout            | 15 seconds                                                                                        |
| Post-quantum KEX           | on                                                                                                |
| Host-key policy            | ask on first use; on change, replace or disconnect                                                |
| Agent forwarding           | off; when on, each use asks for confirmation                                                      |
| Shell integration          | ask when connecting                                                                               |
| Terminal type              | `xterm-256color`                                                                                  |
| Terminal theme / font size | your settings in **Settings → Appearance → Terminal**: by default the app theme's own palette, 14 |
| Mosh server command        | `mosh-server new -s -l LANG=en_US.UTF-8`                                                          |

## Tips

- Put shared credentials on a group via an identity, so rotating a password or key is a single change.
- Give production hosts a distinctive terminal theme such as **Ember (production)** so you always know where you are typing.
- Cloud inventory integrations create and maintain their own group; you can still add settings to it, and hosts inherit them. See [Cloud inventory](/guide/cloud-inventory).

**See also:** [Hosts & groups](/guide/hosts-and-groups) · [Identities & keychain](/concepts/identities-and-keychain)
