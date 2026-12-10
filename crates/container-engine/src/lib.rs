// SPDX-License-Identifier: GPL-3.0-or-later
//! Containers for termwire: Docker and Podman containers and Kubernetes pods on this device or
//! on a host over SSH.
//!
//! * [`exec`]: where programs run (this device, a host over SSH, a container through either),
//!   behind one [`exec::Exec`] trait.
//! * [`discover()`], [`namespaces`], [`pods`] and [`locate`]: the runtimes of a place and what
//!   runs in them, through `docker`, `podman` and `kubectl` themselves (so the user's contexts,
//!   kubeconfig and permissions apply).
//! * [`files::ExecFs`]: the files of a container, as a `sftp_engine::FileSystem` over short
//!   `sh` scripts (containers have no SFTP).
//! * [`cli`]: the command lines that open a shell in a container ([`cli::shell_argv`]),
//!   follow its logs ([`cli::logs_argv`]) or run programs in it ([`cli::exec_prefix`]).
//!
//! What runtimes, containers and clusters print is untrusted ([`parse`]); every word put on a
//! command line from it or from the UI is checked ([`ContainerRef::validate`]) and passed as
//! its own argument, never through a shell.

#![forbid(unsafe_code)]

pub mod cli;
mod discover;
pub mod exec;
pub mod files;
mod model;
pub mod parse;

pub use discover::{ContainerError, discover, locate, namespaces, pods};
pub use model::{
    Availability, Container, ContainerRef, ContainerState, Discovery, KubeContexts, Namespaces,
    Pod, PodContainer, Runtime, RuntimeStatus, Workload,
};
