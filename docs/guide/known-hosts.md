---
title: Known hosts
description: How Termwire verifies host keys, what the trust prompts mean, strict mode, certificate authorities and revoked keys.
---

# Known hosts & host-key verification

A server proves its identity with its **host key**. Checking that key is what protects you from someone intercepting the connection (a man-in-the-middle attack). Termwire verifies the host key of **every hop** of every connection — the target and each jump host — against the **Known Hosts** list in your vault. Usually you only see this the first time you connect to a server, when Termwire asks whether to trust it.

## Common tasks

- **First connection to a server:** compare the fingerprint in **Verify host key** with the server's (see [The prompts](#the-prompts)), then choose **Trust and connect**.
- **Bring over the servers you already trust:** **Import known_hosts** in **Known Hosts** — see [Managing known hosts](#managing-known-hosts).
- **Stop trusting a key:** remove its entry in **Known Hosts**.
- **Never connect to unknown servers:** turn on **Strict host key checking** for a host or group (**SSH** card → **Show more**) — see [Policies](#policies).

## The prompts

| Situation                       | What you see                                                                                                                              |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| First connection to a server    | **Verify host key** with the key type and SHA-256 fingerprint: **Trust and connect**, **Connect once** or **Disconnect**                  |
| The key matches a trusted entry | Nothing — you are connected                                                                                                               |
| The server presents another key | **Host key changed!** with the previous and the new fingerprint: **Replace and connect** or **Disconnect** (there is no **Connect once**) |
| The key is marked `@revoked`    | **Revoked host key** — the connection is blocked without asking                                                                           |

To check a fingerprint, ask the administrator or run on the server:

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

::: danger When the key changes
A changed key means either the server was reinstalled or someone is intercepting your connection. Only continue if you can verify the new fingerprint through another channel.
:::

**Replace and connect** removes only the entries written for exactly this host (or its hashed name). Entries that also name other hosts (`a,b`) or use wildcards (`*.corp`) stay as they are, since they vouch for those hosts too; the new key is added next to them.

## Policies

Per host or group, in the **SSH** card under **Show more** ([inherited](/concepts/groups-and-inheritance) like any other setting):

- **Ask** (default): ask on first use. A changed key is refused unless you deliberately choose **Replace and connect**, which saves the new key in place of the old one.
- **Strict host key checking**: only connect to hosts already in Known Hosts; unknown hosts and changed keys are refused instead of asking. Good for automation-like workflows and production groups whose keys you imported in advance.

## Managing known hosts

**Known Hosts** lists every trusted key with its host patterns and fingerprint, and can be searched by host or fingerprint. Remove entries you no longer trust.

**Import known_hosts** reads an OpenSSH `known_hosts` file, including hashed entries (`|1|salt|hash`, from `HashKnownHosts yes`), comma-separated names, `[host]:port` entries, `!` negations and the markers below. Invalid lines are skipped with a warning, and so are entries whose wildcards reach beyond one domain or IPv4 range (such as `*`, `*.com` or `[*]:2222`), so an imported file cannot trust a key for hosts it does not name. See also [Importing](/guide/importing).

## Certificate authorities

If your organization signs host keys with an SSH certificate authority, import a `known_hosts` file that contains the CA's public key as a `@cert-authority` line:

```text
@cert-authority *.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA… host-ca
```

The CA vouches for every host its pattern covers, so keep the pattern to your own domain: lines with broader patterns, such as `@cert-authority *`, are skipped with a warning.

A host certificate is accepted when:

- it is a _host_ certificate signed by a matching CA key,
- it is currently valid,
- it names the host among its principals, and
- it carries no critical options.

No per-host prompt is needed for servers with valid certificates.

## Revoked keys

Entries marked `@revoked` block a key everywhere — including a certificate's signing CA. Use them to retire a compromised key without waiting for every server to be fixed.

## Algorithm preferences and key changes

When a host is already known, Termwire prefers the host-key algorithms it already trusts for that host during negotiation. If a server then presents a key of a different type, that is treated as a **change** rather than silently accepted. See [Host-key policy](/security/host-keys) for the full decision order.

**See also:** [Jump hosts & proxies](/guide/jump-hosts-and-proxies) · [Importing](/guide/importing#openssh-known-hosts) · [Host-key policy](/security/host-keys)
