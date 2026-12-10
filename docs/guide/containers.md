---
title: Containers
description: Open shells in, follow the logs of, and browse and edit the files of Docker and Podman containers and Kubernetes pods, on this device or on a server over SSH.
---

# Containers

Open a **shell** in a Docker or Podman container or a Kubernetes pod, **follow its logs**, or **browse and edit its files**, as tabs like any other. The containers can run on this device or on a saved host that you reach over SSH. Termwire uses the runtimes' own tools (`docker`, `podman`, `kubectl`), so your Docker contexts, kubeconfig, cloud login plugins and permissions apply exactly as in your own terminal.

## Opening a container

Open the **Containers** dialog:

- for a **saved host**: right-click it in the **Hosts** view and choose **Containers…**, or use the **Containers on this host** button at the bottom of its inspector;
- for **this device**: choose **Containers…** in the command palette or the new tab dialog, or **Containers** at the top of the **Hosts** view.

**Look on** switches between this device and your saved hosts (hosts reached only over Telnet are not offered; on phones and tablets there is no "this device"). **Shell** chooses the shell to start, **Best available** by default, and the filter finds containers and pods by name, image, Compose project, namespace or workload.

The dialog shows which runtimes it found (and why one cannot be used, for example when its daemon is not running), then lists what runs there (**Refresh** looks again):

- **Docker and Podman containers**, running ones first and grouped by Compose project, with their image, status and published ports;
- **Kubernetes pods** of a context and namespace you choose (all namespaces, or one you type when you may not list them). For a pod with several containers, choose the container; the pod's default container is preselected.

For each one, open:

| Action    | Opens                                                                                                                                    |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Shell** | A terminal tab with a login shell in the container: the one chosen under **Shell**, or the first of `bash`, `zsh`, `ash` and `sh` it has |
| **Logs**  | A terminal tab that follows the container's logs, starting with the last 500 lines                                                       |
| **Files** | A [file explorer](/guide/sftp) tab with the container's files                                                                            |

A shell and the files need a running container; logs can be read from a stopped one too.

## In a container's shell

A container's shell works like an SSH session:

- **Ctrl/⌘+click** a file name in the output to open it in the [editor](/guide/editor), and the [project explorer](/guide/files) and [autocomplete](/guide/autocomplete) list the container's files.
- [Shell integration](/guide/shell-integration) is offered once the prompt shows. Termwire asks every time, as a container's shell is not the host's; to load it later, choose **Enable command blocks in this session** in the command palette.
- Splitting the tab opens another shell in the same container, or a file explorer with its files.
- The session is recorded to [session logs](/guide/session-logs) as a container session, if logging is on.

## Files

Containers have no SFTP server, so Termwire reads and changes their files with short `sh` scripts run in the container through `docker exec` or `kubectl exec`. The file explorer, the editor, uploads and downloads, archives, [git](/guide/editor#git) and search work as they do on a host. The container needs `sh` and the usual file tools (`stat`, `cat`, `ls`), as images based on BusyBox (Alpine), GNU coreutils (Debian, Ubuntu, Red Hat) or FreeBSD have them. Containers built `FROM scratch` or as "distroless" images have no shell: their files cannot be browsed.

## Tabs after a restart

With **Settings → General → Reopen tabs on start** on, container tabs and file explorers come back with your other tabs after you unlock (see [Tabs](/guide/terminal#tabs)):

- Docker and Podman containers are found again **by name**, so a container recreated by Compose under the same name is the same container.
- A pod that is gone (a Deployment rolled out, a node was drained) is replaced by the **newest running pod of the same workload**. This also happens while the tab is open: browsing files or opening a shell after a rollout reaches the new pod.

## On a server

On a saved host, Termwire runs the runtime's tool over the host's SSH connection: a container shell opens its own connection (prompts for passwords and host keys show in the tab), the file explorer shares the host's connection. The host needs SSH (not Telnet).

If your user may not use the Docker socket, Termwire tries `sudo -n docker …`. This only works when sudo needs no password for it; Termwire never types a password for sudo. Otherwise, add your user to the `docker` group on the host, or use Podman without root.

## On this device

On the desktop apps, Termwire runs the tools with your **login shell's** environment and `PATH`, so `DOCKER_HOST`, `DOCKER_CONTEXT`, `KUBECONFIG` and authentication plugins (`gke-gcloud-auth-plugin`, `aws`, `kubelogin`) work even when Termwire was started from the Dock or a launcher. Docker Desktop, OrbStack, Rancher Desktop, Colima and Podman Desktop work through their `docker` and `podman` commands.

## Limits

- Termwire does not start, stop or remove containers, or run `kubectl` commands other than reading pods and namespaces and `exec` and `logs`.
- For Kubernetes, the shell runs as the container's user: `kubectl exec` cannot choose another.
- LXC and Incus containers are not supported; reach them over SSH instead.

**See also:** [File explorer & SFTP](/guide/sftp) · [Hosts & groups](/guide/hosts-and-groups) · [Session logs](/guide/session-logs)
