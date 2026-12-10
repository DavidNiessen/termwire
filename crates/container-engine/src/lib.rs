// SPDX-License-Identifier: GPL-3.0-or-later
//! Containers for termwire: Docker and Podman containers and Kubernetes pods on this device or
//! on a host over SSH.
//!
//! * [`exec`]: where programs run (this device, a host over SSH, a container through either),
//!   behind one [`exec::Exec`] trait.

#![forbid(unsafe_code)]

pub mod exec;
