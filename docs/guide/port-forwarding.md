---
title: Port forwarding
description: Saved local, remote and dynamic (SOCKS5) SSH tunnels that start on demand or when the vault unlocks, and ports detected in a terminal forwarded in one click.
---

# Port forwarding

A port forward (an SSH **tunnel**) makes a service on the far side of an SSH connection usable as if it were local, for example a database that only listens inside a private network. **Port Forwarding** in the vault holds saved tunnels. Each rule goes through one SSH host, and that host's jump hosts and proxy, if any.

## Create a tunnel

1. **Port Forwarding → New rule.**
2. Pick the **Forwarding type** (see [Rule types](#rule-types)) and the **SSH host** the tunnel goes through.
3. Fill in the addresses: for a local forward, the **Local address** to listen on and the **Destination address** as seen from the server.
4. **Double-click** the rule to start it.

## Rule types

| Type        | OpenSSH equivalent | Use it to…                                                                       |
| ----------- | ------------------ | -------------------------------------------------------------------------------- |
| **Local**   | `-L`               | reach a service that is only reachable from the server (a database, an admin UI) |
| **Remote**  | `-R`               | make a service on your device reachable from the server                          |
| **Dynamic** | `-D`               | turn your device into a SOCKS proxy (SOCKS5 and SOCKS4a) into the remote network |

Example: open a database that only listens inside a private network:

| Field               | Value              |
| ------------------- | ------------------ |
| Forwarding type     | Local              |
| SSH host            | `bastion-prod`     |
| Local address       | `127.0.0.1:5432`   |
| Destination address | `db.internal:5432` |

Then point your database client at `127.0.0.1:5432`.

## Starting and stopping

- **Double-click** a rule (or use **Start** / **Stop**). The rule shows whether it is active and how many connections it currently carries.
- Enable **Start automatically when the vault unlocks** for tunnels you always want.
- Locking the vault stops all tunnels.

Tunnels and file explorer panes share a pool of SSH connections, so several tunnels or file panes for the same host reuse one login.

## Binding to other interfaces

By default local and dynamic forwards listen on `127.0.0.1`. You can bind to another address such as `0.0.0.0`, and Termwire will warn you: **the tunnel is then reachable from other machines on your network**; for a dynamic forward, that is an open proxy into the remote network. For remote forwards, binding to non-loopback addresses on the server also requires `GatewayPorts` in the server's `sshd_config`.

## Ports detected in a terminal

When a program in a terminal starts listening on a port, for example a dev server on a remote host, Termwire notices and offers to forward it to your device and open it in one click.

- **In the output.** Addresses on the machine itself (`http://localhost:5173/`, `127.0.0.1:8080`, `0.0.0.0:3000`, `[::1]:4000`) and phrases such as `listening on port 3000` are recognised in what programs print. Addresses of other machines, connection strings (`postgres://…@localhost:5432`) and lines that report a failure (`address already in use`) are left out.
- **On the host.** On a Linux SSH host, Termwire also lists the ports the host listens on (on its loopback interface or on every interface). They are read from `/proc/net/tcp` and `/proc/net/tcp6` over the session's own SFTP channel while the **Ports** panel is open: nothing is run on the server. Hosts without SFTP or `/proc` simply list none.

A new port shows a small notice in the corner of the terminal: **Port 5173 is listening · Forward & open**. It does not take the keyboard from the terminal; **×** dismisses it, and a dismissed port is not offered again in that session. Click the text of the notice to see every port.

A port stays only while something still listens on it:

- **With [shell integration](/guide/hosts-and-groups#shell-integration-os-detection-and-history-import)** Termwire knows which command printed a port. When that command ends (you stop the dev server with <kbd>Ctrl</kbd>+<kbd>C</kbd>, or it crashes), its notice goes away, and the port goes from the panel too, unless the machine still listens on it (a server the command left running in the background). A command that only prints an address and ends (`docker ps`, `cat server.log`) offers nothing.
- **Without it**, a port stays while the machine lists it as listening, checked every few seconds once the program had a moment to start.

The machine's listening ports are those of your device for a local terminal (read from the system, nothing is connected to), and those read from `/proc` on a Linux SSH host (see above). Where they can't be read (other hosts, Mosh, containers on a host), a port goes when its command ends, or stays for the session when no command is known.

### The Ports panel

Open it from the **Ports** view of the side panel (<kbd>Mod</kbd>+<kbd>.</kbd>), with **Show ports** in the command palette (a key for it can be set under **Settings → Shortcuts**), or from the notice. It lists the ports found in the terminal's output, newest first, then the other ports the host listens on, and for each one:

- **Forward & open** forwards the port and opens it in your browser; once forwarded, **Open** opens it again;
- **Copy URL** copies the address it is reached at on your device;
- **Stop** stops the forward;
- **Save as rule** saves it as a local forwarding rule of the host, so it outlives the session (a running forward is handed over to the rule on the same local port).

A port the host does not list as listening is marked **Not listening**.

### How a detected port is forwarded

- The forward goes through the terminal's own SSH connection (no second login) and reaches only the host itself (`localhost` or the loopback address the program listens on). A Mosh session, whose SSH connection ends once Mosh runs, uses its saved host's pooled connection.
- It listens on `127.0.0.1` on the **same port** when that port is free on your device, else on a free port the system picks; a short message says so, and the panel shows the mapping (**Forwarded to localhost:5174**).
- It is **ad hoc**: it stops when the session ends or the vault locks, unless you saved it as a rule.
- In a **local terminal** the port is already on your device: there is only **Open** and **Copy URL**.
- In a **container** terminal on a host, the port is forwarded from the host, so it is reachable when the container publishes it on the same port (or uses the host's network); the host's listening ports are not read, as they are not the container's. Telnet and serial terminals have no ports to offer.

Only the path of an address is kept when it is opened (`/app`, not `?token=…`), and only `http` and `https` addresses are opened.

The three switches under **Settings → Terminal → Detected ports**: **Detect ports**, **Notify on new ports** and **Read listening ports from the host**, all on by default.

## Importing forwards

`LocalForward`, `RemoteForward` and `DynamicForward` lines from `~/.ssh/config` and PuTTY `PortForwardings` become rules on import; see [Importing](/guide/importing).

**See also:** [Jump hosts & proxies](/guide/jump-hosts-and-proxies) · [File explorer (SFTP)](/guide/sftp)
