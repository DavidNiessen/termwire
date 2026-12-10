// SPDX-License-Identifier: GPL-3.0-or-later
//! Programs in a container that is found again when it is replaced.

use super::{Events, Exec, ExecError, ExecOptions, Output, Prefixed, Stream};
use crate::cli::exec_prefix;
use crate::{ContainerRef, locate};
use async_trait::async_trait;
use std::sync::Arc;
use tokio::sync::Mutex;

/// Runs programs in the container a [`ContainerRef`] names, started from the place its runtime
/// runs (this device, a host over SSH).
///
/// The container is looked up ([`locate`]) before the first program and again after one
/// reports it gone, so a saved pod whose Deployment rolled out is replaced by a running pod
/// of the same workload instead of failing for good.
#[derive(Debug)]
pub struct InContainer {
    place: Arc<dyn Exec>,
    wanted: ContainerRef,
    /// The container as last looked up, with the words that enter it.
    found: Mutex<Option<(ContainerRef, Prefixed)>>,
}

impl InContainer {
    /// Programs in the container `wanted` names, its runtime's tool started through `place`.
    ///
    /// # Errors
    ///
    /// When `wanted` could be read as an option or a second command line.
    pub fn new(place: Arc<dyn Exec>, wanted: ContainerRef) -> Result<Self, crate::cli::InvalidRef> {
        wanted.validate()?;
        Ok(Self {
            place,
            wanted,
            found: Mutex::new(None),
        })
    }

    /// The container this runs programs in, as it was asked for.
    #[must_use]
    pub fn wanted(&self) -> &ContainerRef {
        &self.wanted
    }

    /// The container as it was last found (another pod of the workload after a rollout);
    /// `None` before the first program ran.
    pub async fn found(&self) -> Option<ContainerRef> {
        self.found.lock().await.as_ref().map(|(r, _)| r.clone())
    }

    /// Uses `found` (looked up by the caller) until it is gone.
    pub async fn set_found(&self, found: ContainerRef) {
        let exec = Prefixed::new(self.place.clone(), exec_prefix(&found));
        *self.found.lock().await = Some((found, exec));
    }

    async fn exec(&self) -> Result<Prefixed, ExecError> {
        let mut found = self.found.lock().await;
        if let Some((_, exec)) = &*found {
            return Ok(exec.clone());
        }
        let r = locate(&*self.place, &self.wanted)
            .await
            .map_err(|e| match e {
                crate::ContainerError::Exec(e) => e,
                other => ExecError::Io(other.to_string()),
            })?;
        let exec = Prefixed::new(self.place.clone(), exec_prefix(&r));
        *found = Some((r, exec.clone()));
        Ok(exec)
    }

    /// Forgets the container found, so the next program looks it up again.
    async fn lost(&self) {
        *self.found.lock().await = None;
    }
}

/// Whether a runtime's tool failed because the container is not there (or not running).
pub(crate) fn gone(stderr: &[u8]) -> bool {
    let msg = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    msg.contains("no such container")
        || msg.contains("is not running")
        || msg.contains("container not found")
        || (msg.contains("pods \"") && msg.contains("not found"))
        || msg.contains("cannot exec in a stopped")
}

#[async_trait]
impl Exec for InContainer {
    fn key(&self) -> String {
        // What was asked for, not what was found: one container for caches across rollouts.
        format!(
            "{} {}",
            self.place.key(),
            super::quote::sh_words(&exec_prefix(&self.wanted))
        )
    }

    fn is_closed(&self) -> bool {
        self.place.is_closed()
    }

    async fn output(&self, argv: &[String], opts: ExecOptions) -> Result<Output, ExecError> {
        let out = self.exec().await?.output(argv, opts).await?;
        if !out.success() && gone(&out.stderr) {
            self.lost().await;
        }
        Ok(out)
    }

    async fn events(&self, argv: &[String], stdin: Option<&[u8]>) -> Result<Events, ExecError> {
        self.exec().await?.events(argv, stdin).await
    }

    async fn stream(&self, argv: &[String]) -> Result<Stream, ExecError> {
        self.exec().await?.stream(argv).await
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::Runtime;
    use crate::exec::LocalExec;

    #[test]
    fn knows_a_container_that_is_gone() {
        assert!(gone(
            b"Error response from daemon: No such container: web\n"
        ));
        assert!(gone(
            b"Error response from daemon: container abc is not running\n"
        ));
        assert!(gone(
            b"Error from server (NotFound): pods \"web-6d4\" not found\n"
        ));
        assert!(gone(b"Error: can only create exec sessions on running containers: container state improper / cannot exec in a stopped container\n"));
        assert!(!gone(b"cat: /etc/x: No such file or directory\n"));
        assert!(!gone(b"sh: git: not found\n"));
    }

    #[tokio::test]
    async fn refuses_a_name_read_as_an_option() {
        let r = ContainerRef {
            runtime: Runtime::Docker,
            target: "--privileged".into(),
            label: "x".into(),
            sudo: false,
            context: None,
            namespace: None,
            container: None,
            workload: None,
            user: None,
        };
        let place: Arc<dyn Exec> = Arc::new(LocalExec::new(Vec::new(), Vec::new()));
        assert!(InContainer::new(place, r).is_err());
    }

    #[tokio::test]
    async fn keeps_its_key_when_found_again() {
        let r = ContainerRef {
            runtime: Runtime::Docker,
            target: "web".into(),
            label: "web".into(),
            sudo: false,
            context: None,
            namespace: None,
            container: None,
            workload: None,
            user: None,
        };
        let place: Arc<dyn Exec> = Arc::new(LocalExec::new(Vec::new(), Vec::new()));
        let c = InContainer::new(place, r.clone()).expect("valid");
        let before = c.key();
        let mut other = r;
        other.target = "web-2".into();
        c.set_found(other.clone()).await;
        assert_eq!(c.key(), before);
        assert_eq!(c.found().await, Some(other));
        c.lost().await;
        assert_eq!(c.found().await, None);
    }
}
