// SPDX-License-Identifier: GPL-3.0-or-later
//! Docker and Podman containers and Kubernetes pods, on this device or on a saved host over
//! SSH: listing them, and running programs (file browsing, git, search) in them. Shells and
//! logs are terminal sessions (`sessions::container`).

use crate::error::{CmdError, CmdResult, ErrorCode};
use container_engine::exec::{Exec, InContainer, SshExec};
use container_engine::{ContainerError, ContainerRef, Discovery, Namespaces, Pod};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::{AppHandle, Manager};

/// Where a container's runtime runs.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ContainerPlace {
    /// This device (desktop only).
    Local,
    /// A saved host, over its SSH connection.
    #[serde(rename_all = "camelCase")]
    Host { host_id: String },
}

impl ContainerPlace {
    /// The saved host, if the runtime runs on one.
    pub fn host_id(&self) -> Option<&str> {
        match self {
            Self::Local => None,
            Self::Host { host_id } => Some(host_id),
        }
    }
}

/// At most this many containers keep their programs' place (and the pod found for them).
const MAX_OPEN: usize = 64;

/// The containers whose files or repositories are open, each found again (another pod of its
/// workload) when it is replaced.
#[derive(Default)]
pub struct ContainersState {
    open: Mutex<HashMap<(ContainerPlace, ContainerRef), Arc<InContainer>>>,
}

impl ContainersState {
    /// Forgets every container (on vault lock: their SSH connections close).
    pub fn reset(&self) {
        self.open.lock().clear();
    }
}

/// Names a container of a place for caches: the same key, the same files. Its label (only
/// shown) is left out.
pub(crate) fn container_key(place: &ContainerPlace, c: &ContainerRef) -> String {
    let place = match place {
        ContainerPlace::Local => "local".to_owned(),
        ContainerPlace::Host { host_id } => format!("host:{host_id}"),
    };
    // Each part is checked to hold no newline and is put in as JSON, so no two containers
    // share a key.
    let words = serde_json::json!([
        place,
        c.runtime,
        c.target,
        c.sudo,
        c.context,
        c.namespace,
        c.container,
        c.user,
    ]);
    words.to_string()
}

/// A container error as a command error.
pub(crate) fn map_container(e: ContainerError) -> CmdError {
    match e {
        ContainerError::Exec(e) => crate::net::map_exec(e),
        ContainerError::Missing(tool) => {
            CmdError::new(ErrorCode::Unsupported, format!("{tool} is not installed"))
        }
        ContainerError::Invalid(e) => CmdError::invalid(e.to_string()),
        e @ ContainerError::NoPod { .. } => CmdError::not_found(e.to_string()),
        e => CmdError::internal(e.to_string()),
    }
}

/// Where programs run on this device: in the login shell's environment, so `DOCKER_HOST`,
/// `KUBECONFIG` and the `PATH` the user's tools are on apply (an app started from the Dock or
/// a desktop menu has neither).
#[cfg(desktop)]
pub(crate) async fn local_place() -> CmdResult<container_engine::exec::LocalExec> {
    let (env, path) = tauri::async_runtime::spawn_blocking(|| {
        (crate::shell_env::vars(), crate::shell_env::search_path())
    })
    .await
    .map_err(|e| CmdError::internal(e.to_string()))?;
    Ok(container_engine::exec::LocalExec::new(env, path))
}

#[cfg(desktop)]
pub(crate) async fn local_exec() -> CmdResult<Arc<dyn Exec>> {
    Ok(Arc::new(local_place().await?))
}

#[cfg(mobile)]
pub(crate) async fn local_exec() -> CmdResult<Arc<dyn Exec>> {
    Err(CmdError::new(
        ErrorCode::Unsupported,
        "containers on this device are not available on this platform",
    ))
}

/// Where the runtime's tools of `place` run: this device, or the host's pooled SSH connection
/// (connecting if needed).
pub(crate) async fn place_exec(
    app: &AppHandle,
    place: &ContainerPlace,
) -> CmdResult<Arc<dyn Exec>> {
    match place {
        ContainerPlace::Local => local_exec().await,
        ContainerPlace::Host { host_id } => {
            let pool = app.state::<crate::net::ConnectionPool>();
            let conn = pool.get(app, host_id).await?;
            Ok(Arc::new(SshExec::new(conn)))
        }
    }
}

/// Where programs run in `container` of `place`, kept while its connection lasts.
pub(crate) async fn container_exec(
    app: &AppHandle,
    place: &ContainerPlace,
    container: &ContainerRef,
) -> CmdResult<Arc<dyn Exec>> {
    let state = app.state::<ContainersState>();
    let key = (place.clone(), container.clone());
    if let Some(c) = state.open.lock().get(&key)
        && !c.is_closed()
    {
        return Ok(c.clone());
    }
    let exec = place_exec(app, place).await?;
    let c = Arc::new(
        InContainer::new(exec, container.clone()).map_err(|e| CmdError::invalid(e.to_string()))?,
    );
    let mut open = state.open.lock();
    open.retain(|_, c| !c.is_closed());
    if open.len() >= MAX_OPEN {
        open.clear();
    }
    open.insert(key, c.clone());
    Ok(c)
}

/// The container runtimes of `place` (Docker, Podman, Kubernetes), each with whether it can
/// be used, and the Docker and Podman containers and Kubernetes contexts there.
#[tauri::command]
#[specta::specta]
pub async fn containers_discover(app: AppHandle, place: ContainerPlace) -> CmdResult<Discovery> {
    let exec = place_exec(&app, &place).await?;
    Ok(container_engine::discover(&*exec).await)
}

/// The namespaces of a Kubernetes context (`None`: the current one) and the one it uses.
#[tauri::command]
#[specta::specta]
pub async fn containers_namespaces(
    app: AppHandle,
    place: ContainerPlace,
    context: Option<String>,
) -> CmdResult<Namespaces> {
    let exec = place_exec(&app, &place).await?;
    container_engine::namespaces(&*exec, context.as_deref())
        .await
        .map_err(map_container)
}

/// The pods of a namespace (`None`: of all namespaces) in a Kubernetes context.
#[tauri::command]
#[specta::specta]
pub async fn containers_pods(
    app: AppHandle,
    place: ContainerPlace,
    context: Option<String>,
    namespace: Option<String>,
) -> CmdResult<Vec<Pod>> {
    let exec = place_exec(&app, &place).await?;
    container_engine::pods(&*exec, context.as_deref(), namespace.as_deref())
        .await
        .map_err(map_container)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_read_as_the_ui_writes_them() {
        let local: ContainerPlace = serde_json::from_str(r#"{"type":"local"}"#).expect("local");
        assert_eq!(local, ContainerPlace::Local);
        let host: ContainerPlace =
            serde_json::from_str(r#"{"type":"host","hostId":"h1"}"#).expect("host");
        assert_eq!(host.host_id(), Some("h1"));
    }

    #[test]
    fn keys_ignore_the_label() {
        let mut c = ContainerRef {
            runtime: container_engine::Runtime::Docker,
            target: "web".into(),
            label: "web".into(),
            sudo: false,
            context: None,
            namespace: None,
            container: None,
            workload: None,
            user: None,
        };
        let key = container_key(&ContainerPlace::Local, &c);
        // The UI computes the same key (`features/containers/model.ts`, tested there too).
        assert_eq!(key, r#"["local","docker","web",false,null,null,null,null]"#);
        c.label = "other".into();
        assert_eq!(container_key(&ContainerPlace::Local, &c), key);
        c.user = Some("root".into());
        assert_ne!(container_key(&ContainerPlace::Local, &c), key);
        let host = ContainerPlace::Host {
            host_id: "h".into(),
        };
        assert_ne!(
            container_key(&host, &c),
            container_key(&ContainerPlace::Local, &c)
        );
    }

    #[test]
    fn errors_keep_their_meaning() {
        let e = map_container(ContainerError::Missing("kubectl"));
        assert!(matches!(e.code, ErrorCode::Unsupported));
        let e = map_container(ContainerError::NoPod {
            kind: "Deployment".into(),
            name: "web".into(),
        });
        assert!(matches!(e.code, ErrorCode::NotFound));
    }
}
