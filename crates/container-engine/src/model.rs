// SPDX-License-Identifier: GPL-3.0-or-later
//! What the app shows and opens: runtimes, containers, pods and the reference to one of them
//! that terminal and file explorer tabs keep.

use serde::{Deserialize, Serialize};

/// A container runtime, driven through its command-line tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum Runtime {
    /// `docker` (also Docker Desktop, OrbStack, Colima and Rancher Desktop's `docker`).
    Docker,
    Podman,
    /// `kubectl`, with the user's kubeconfig.
    Kubernetes,
}

impl Runtime {
    /// The program that drives it.
    #[must_use]
    pub const fn program(self) -> &'static str {
        match self {
            Self::Docker => "docker",
            Self::Podman => "podman",
            Self::Kubernetes => "kubectl",
        }
    }
}

/// The workload a pod belongs to (`Deployment`, `StatefulSet`, `DaemonSet`, `Job`…): pods
/// come and go with new names, their workload stays.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Workload {
    pub kind: String,
    pub name: String,
}

/// A container to open a shell or the files of: what terminal and file explorer tabs keep
/// (and restore after a restart).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ContainerRef {
    pub runtime: Runtime,
    /// Docker and Podman: the container's name (or its id when it has none), which survives
    /// recreating it with the same name. Kubernetes: the pod's name.
    pub target: String,
    /// Shown in tab titles: the container's name; for a pod with several containers,
    /// `pod/container`.
    pub label: String,
    /// The runtime's tool runs with `sudo -n` (the user may not use the Docker socket, but
    /// may use sudo without a password).
    #[serde(default)]
    pub sudo: bool,
    /// Kubernetes: the kubeconfig context; `None`: the current one.
    #[serde(default)]
    pub context: Option<String>,
    /// Kubernetes: the pod's namespace.
    #[serde(default)]
    pub namespace: Option<String>,
    /// Kubernetes: the container in the pod; `None`: the pod's default container.
    #[serde(default)]
    pub container: Option<String>,
    /// Kubernetes: the pod's workload, to find a running pod of it when this one is gone.
    #[serde(default)]
    pub workload: Option<Workload>,
    /// The user to run as in the container; `None`: the image's user.
    #[serde(default)]
    pub user: Option<String>,
}

/// The state of a Docker or Podman container.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ContainerState {
    Running,
    Paused,
    Restarting,
    Created,
    Exited,
    Dead,
    Other,
}

impl ContainerState {
    /// The state a runtime reports (`running`, `exited`, Podman's `stopped`…).
    #[must_use]
    pub fn parse(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "running" | "up" => Self::Running,
            "paused" => Self::Paused,
            "restarting" => Self::Restarting,
            "created" | "configured" | "initialized" => Self::Created,
            "exited" | "stopped" => Self::Exited,
            "dead" | "removing" => Self::Dead,
            _ => Self::Other,
        }
    }
}

/// A Docker or Podman container.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Container {
    pub runtime: Runtime,
    /// Full id.
    pub id: String,
    /// The container's name (without Docker's leading `/`); empty when it has none.
    pub name: String,
    pub image: String,
    pub state: ContainerState,
    /// The runtime's own words: `Up 2 hours`, `Exited (0) 3 days ago`.
    pub status: String,
    /// Published ports, e.g. `0.0.0.0:8080->80/tcp`.
    pub ports: String,
    /// Docker Compose (or podman-compose) project and service, when it belongs to one.
    pub project: Option<String>,
    pub service: Option<String>,
    /// Podman: the pod it runs in.
    pub pod: Option<String>,
    /// Its tool runs with `sudo -n` (see [`ContainerRef::sudo`]).
    pub sudo: bool,
}

impl Container {
    /// The reference that opens it.
    #[must_use]
    pub fn reference(&self) -> ContainerRef {
        let label = if self.name.is_empty() {
            self.id.chars().take(12).collect()
        } else {
            self.name.clone()
        };
        ContainerRef {
            runtime: self.runtime,
            target: if self.name.is_empty() {
                self.id.clone()
            } else {
                self.name.clone()
            },
            label,
            sudo: self.sudo,
            context: None,
            namespace: None,
            container: None,
            workload: None,
            user: None,
        }
    }
}

/// A container of a Kubernetes pod.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PodContainer {
    pub name: String,
    pub image: String,
    pub ready: bool,
    pub running: bool,
    /// The pod's default container (`kubectl.kubernetes.io/default-container`, else the
    /// first).
    pub default: bool,
}

/// A Kubernetes pod.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Pod {
    pub name: String,
    pub namespace: String,
    /// `Running`, `Pending`, `Succeeded`, `Failed`, `Unknown`.
    pub phase: String,
    /// Being deleted.
    pub terminating: bool,
    pub containers: Vec<PodContainer>,
    pub workload: Option<Workload>,
    pub node: Option<String>,
    /// RFC 3339.
    pub created: Option<String>,
}

impl Pod {
    /// The reference that opens `container` of it (in `context`).
    #[must_use]
    pub fn reference(&self, context: Option<&str>, container: Option<&str>) -> ContainerRef {
        let label = match container {
            Some(c) if self.containers.len() > 1 => format!("{}/{c}", self.name),
            _ => self.name.clone(),
        };
        ContainerRef {
            runtime: Runtime::Kubernetes,
            target: self.name.clone(),
            label,
            sudo: false,
            context: context.map(str::to_owned),
            namespace: Some(self.namespace.clone()),
            container: container.map(str::to_owned),
            workload: self.workload.clone(),
            user: None,
        }
    }
}

/// Whether a runtime can be used where it was looked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum Availability {
    Available,
    /// Its tool is not installed.
    Missing,
    /// The user may not use it (not in the `docker` group, and sudo asks for a password).
    PermissionDenied,
    /// Installed, but its daemon or cluster does not answer.
    Unreachable,
    /// It failed in another way (see the message).
    Failed,
}

/// A runtime where containers were looked for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub runtime: Runtime,
    pub availability: Availability,
    /// Usable only through `sudo -n`.
    pub sudo: bool,
    /// What the tool said when it failed (its first lines).
    pub message: Option<String>,
}

/// The kubeconfig contexts kubectl knows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct KubeContexts {
    pub contexts: Vec<String>,
    pub current: Option<String>,
}

/// The containers of a place, and the runtimes found there.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Discovery {
    pub runtimes: Vec<RuntimeStatus>,
    /// Docker and Podman containers, running ones first.
    pub containers: Vec<Container>,
    /// `None` when kubectl is not installed or knows no cluster.
    pub kubernetes: Option<KubeContexts>,
}

/// The namespaces of a cluster the user may list, and the context's own one.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Namespaces {
    /// Empty when the user may not list them.
    pub names: Vec<String>,
    /// The context's namespace (`default` when it sets none).
    pub current: String,
}
