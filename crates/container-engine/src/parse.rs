// SPDX-License-Identifier: GPL-3.0-or-later
//! Reading what `docker ps`, `podman ps` and `kubectl` print.
//!
//! The output comes from a host (and from containers and clusters on it), so it is untrusted:
//! nothing here panics on any input, entries that cannot be read are skipped, and every
//! string kept is bounded.

use crate::model::{Container, ContainerState, KubeContexts, Pod, PodContainer, Runtime, Workload};
use serde_json::Value;

/// Longest string kept from the output (names, images, statuses).
const MAX_FIELD: usize = 512;
/// Most entries kept from one listing.
pub const MAX_ENTRIES: usize = 10_000;

/// Compose labels: Docker Compose's, and podman-compose's own.
const PROJECT_LABELS: &[&str] = &["com.docker.compose.project", "io.podman.compose.project"];
const SERVICE_LABELS: &[&str] = &["com.docker.compose.service", "io.podman.compose.service"];

fn bounded(s: &str) -> String {
    let s = s.trim();
    if s.len() <= MAX_FIELD {
        return s.to_owned();
    }
    let mut end = MAX_FIELD;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_owned()
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .map(bounded)
        .unwrap_or_default()
}

fn nonempty(s: String) -> Option<String> {
    (!s.is_empty()).then_some(s)
}

/// Docker's `Labels` field: `k=v,k=v`. Values may contain commas, so only keys known to hold
/// none (Compose's project and service names) are read from it.
fn docker_label(labels: &str, keys: &[&str]) -> Option<String> {
    labels.split(',').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        keys.contains(&k.trim())
            .then(|| bounded(v))
            .and_then(nonempty)
    })
}

/// `docker ps -a --no-trunc --format '{{json .}}'`: one JSON object per line.
pub fn docker_ps(out: &[u8], sudo: bool) -> Vec<Container> {
    String::from_utf8_lossy(out)
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
        .filter(Value::is_object)
        .take(MAX_ENTRIES)
        .filter_map(|v| {
            let id = text(&v, "ID");
            if id.is_empty() {
                return None;
            }
            // Containers with legacy links have several names; the first is its own.
            let name = text(&v, "Names")
                .split(',')
                .next()
                .unwrap_or_default()
                .trim_start_matches('/')
                .to_owned();
            let labels = text(&v, "Labels");
            let status = text(&v, "Status");
            let state = match v.get("State").and_then(Value::as_str) {
                Some(s) => ContainerState::parse(s),
                // Docker before 20.10 has no `State`: read it from the status.
                None => state_from_status(&status),
            };
            Some(Container {
                runtime: Runtime::Docker,
                id,
                name,
                image: text(&v, "Image"),
                state,
                status,
                ports: text(&v, "Ports"),
                project: docker_label(&labels, PROJECT_LABELS),
                service: docker_label(&labels, SERVICE_LABELS),
                pod: None,
                sudo,
            })
        })
        .collect()
}

/// The state in words such as `Up 2 hours (Paused)` or `Exited (0) 3 days ago`.
fn state_from_status(status: &str) -> ContainerState {
    let s = status.to_ascii_lowercase();
    if s.contains("(paused)") {
        ContainerState::Paused
    } else if s.starts_with("up") {
        ContainerState::Running
    } else if s.starts_with("restarting") {
        ContainerState::Restarting
    } else if s.starts_with("created") {
        ContainerState::Created
    } else if s.starts_with("exited") {
        ContainerState::Exited
    } else if s.starts_with("dead") || s.starts_with("removal") {
        ContainerState::Dead
    } else {
        ContainerState::Other
    }
}

fn podman_ports(v: Option<&Value>) -> String {
    let Some(Value::Array(ports)) = v else {
        return String::new();
    };
    let list: Vec<String> = ports
        .iter()
        .take(64)
        .filter_map(|p| {
            let container = p.get("container_port")?.as_u64()?;
            let protocol = p.get("protocol").and_then(Value::as_str).unwrap_or("tcp");
            let host = p.get("host_port").and_then(Value::as_u64).unwrap_or(0);
            let ip = p.get("host_ip").and_then(Value::as_str).unwrap_or("");
            let ip = if ip.is_empty() { "0.0.0.0" } else { ip };
            Some(if host == 0 {
                format!("{container}/{protocol}")
            } else {
                format!("{ip}:{host}->{container}/{protocol}")
            })
        })
        .collect();
    bounded(&list.join(", "))
}

/// `podman ps -a --format json`: one JSON array (empty output when there is nothing).
/// The infrastructure containers of pods are left out.
pub fn podman_ps(out: &[u8], sudo: bool) -> Result<Vec<Container>, String> {
    let s = String::from_utf8_lossy(out);
    if s.trim().is_empty() {
        return Ok(Vec::new());
    }
    let v: Value = serde_json::from_str(s.trim()).map_err(|e| format!("podman ps: {e}"))?;
    let Value::Array(items) = v else {
        return Err("podman ps: not a list".into());
    };
    Ok(items
        .iter()
        .filter(|c| c.get("IsInfra").and_then(Value::as_bool) != Some(true))
        .take(MAX_ENTRIES)
        .filter_map(|c| {
            let id = text(c, "Id");
            if id.is_empty() {
                return None;
            }
            let name = match c.get("Names") {
                Some(Value::Array(n)) => n.first().and_then(Value::as_str).map(bounded),
                Some(Value::String(n)) => Some(bounded(n)),
                _ => None,
            }
            .unwrap_or_default();
            let status = text(c, "Status");
            let state = match c.get("State") {
                Some(Value::String(s)) => ContainerState::parse(s),
                _ => state_from_status(&status),
            };
            let label = |keys: &[&str]| {
                let labels = c.get("Labels")?;
                keys.iter()
                    .find_map(|k| labels.get(*k).and_then(Value::as_str))
                    .map(bounded)
                    .and_then(nonempty)
            };
            Some(Container {
                runtime: Runtime::Podman,
                id,
                name,
                image: text(c, "Image"),
                state,
                status,
                ports: podman_ports(c.get("Ports")),
                project: label(PROJECT_LABELS),
                service: label(SERVICE_LABELS),
                pod: nonempty(text(c, "PodName")),
                sudo,
            })
        })
        .collect())
}

/// Lines of a listing (`kubectl config get-contexts -o name`, `kubectl get ns -o name`),
/// without a `kind/` prefix, empty lines and duplicates.
pub fn names(out: &[u8], prefix: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    String::from_utf8_lossy(out)
        .lines()
        .map(|l| bounded(l.trim().strip_prefix(prefix).unwrap_or(l.trim())))
        .filter(|l| !l.is_empty() && seen.insert(l.clone()))
        .take(MAX_ENTRIES)
        .collect()
}

/// kubectl's contexts and the current one (`kubectl config current-context` fails, with
/// nothing on stdout, when none is set).
pub fn kube_contexts(contexts: &[u8], current: &[u8]) -> KubeContexts {
    let contexts = names(contexts, "");
    let current = names(current, "")
        .into_iter()
        .next()
        .filter(|c| contexts.contains(c));
    KubeContexts { contexts, current }
}

/// The workload of a pod: its controller, with a ReplicaSet made by a Deployment named after
/// the Deployment (the ReplicaSet's name is the Deployment's, a dash and the pod template
/// hash).
fn workload(meta: &Value) -> Option<Workload> {
    let owners = meta.get("ownerReferences")?.as_array()?;
    let owner = owners
        .iter()
        .find(|o| o.get("controller").and_then(Value::as_bool) == Some(true))
        .or_else(|| owners.first())?;
    let kind = text(owner, "kind");
    let name = text(owner, "name");
    if kind.is_empty() || name.is_empty() {
        return None;
    }
    let hash = meta
        .get("labels")
        .and_then(|l| l.get("pod-template-hash"))
        .and_then(Value::as_str);
    if kind == "ReplicaSet"
        && let Some(hash) = hash
        && let Some(deployment) = name.strip_suffix(&format!("-{hash}"))
        && !deployment.is_empty()
    {
        return Some(Workload {
            kind: "Deployment".into(),
            name: deployment.to_owned(),
        });
    }
    Some(Workload { kind, name })
}

/// `kubectl get pods -o json`: a `List` of pods.
pub fn pods(out: &[u8]) -> Result<Vec<Pod>, String> {
    let v: Value = serde_json::from_slice(out).map_err(|e| format!("kubectl get pods: {e}"))?;
    let Some(items) = v.get("items").and_then(Value::as_array) else {
        return Err("kubectl get pods: no items".into());
    };
    Ok(items.iter().take(MAX_ENTRIES).filter_map(pod).collect())
}

fn pod(p: &Value) -> Option<Pod> {
    let meta = p.get("metadata")?;
    let name = text(meta, "name");
    if name.is_empty() {
        return None;
    }
    let spec = p.get("spec");
    let status = p.get("status");
    let statuses: Vec<&Value> = status
        .and_then(|s| s.get("containerStatuses"))
        .and_then(Value::as_array)
        .map(|a| a.iter().collect())
        .unwrap_or_default();
    let default = meta
        .get("annotations")
        .and_then(|a| a.get("kubectl.kubernetes.io/default-container"))
        .and_then(Value::as_str);
    let specs: Vec<&Value> = spec
        .and_then(|s| s.get("containers"))
        .and_then(Value::as_array)
        .map(|a| a.iter().take(64).collect())
        .unwrap_or_default();
    let has_default = default.is_some_and(|d| specs.iter().any(|c| text(c, "name") == d));
    let containers = specs
        .iter()
        .enumerate()
        .filter_map(|(i, c)| {
            let cname = text(c, "name");
            if cname.is_empty() {
                return None;
            }
            let st = statuses.iter().find(|s| text(s, "name") == cname);
            Some(PodContainer {
                ready: st
                    .and_then(|s| s.get("ready"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                running: st
                    .and_then(|s| s.get("state"))
                    .is_some_and(|s| s.get("running").is_some()),
                default: if has_default {
                    default == Some(cname.as_str())
                } else {
                    i == 0
                },
                image: text(c, "image"),
                name: cname,
            })
        })
        .collect();
    Some(Pod {
        namespace: text(meta, "namespace"),
        phase: status.map(|s| text(s, "phase")).unwrap_or_default(),
        terminating: meta.get("deletionTimestamp").is_some_and(|d| !d.is_null()),
        containers,
        workload: workload(meta),
        node: spec.map(|s| text(s, "nodeName")).and_then(nonempty),
        created: nonempty(text(meta, "creationTimestamp")),
        name,
    })
}

/// The pod to use for a workload whose pod is gone: a running one, not being deleted, with
/// the container (when one is named), the newest first.
#[must_use]
pub fn pick_pod<'a>(
    pods: &'a [Pod],
    workload: &Workload,
    container: Option<&str>,
) -> Option<&'a Pod> {
    pods.iter()
        .filter(|p| p.workload.as_ref() == Some(workload) && !p.terminating)
        .filter(|p| p.phase == "Running")
        .filter(|p| container.is_none_or(|c| p.containers.iter().any(|x| x.name == c && x.running)))
        .max_by(|a, b| a.created.cmp(&b.created))
}

/// The first lines of what a tool said when it failed, for the UI.
#[must_use]
pub fn message(stderr: &[u8], stdout: &[u8]) -> String {
    let s = if stderr.iter().any(|b| !b.is_ascii_whitespace()) {
        stderr
    } else {
        stdout
    };
    let text = String::from_utf8_lossy(s);
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .take(3)
        .collect();
    bounded(&lines.join("\n"))
}

/// What a failed run of a runtime's tool means.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// The tool is not installed (exit status 127 from the server's shell).
    Missing,
    /// It may not use the daemon's socket.
    Permission,
    /// Its daemon or cluster does not answer.
    Unreachable,
    /// `sudo -n` wants a password.
    SudoPassword,
    Other,
}

/// Reads a failure from the exit status and the tool's words (which are English: the tools
/// are not translated).
#[must_use]
pub fn failure(status: Option<u32>, stderr: &[u8]) -> Failure {
    let s = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    if status == Some(127)
        || s.contains("command not found")
        || s.contains("not found in $path")
        || (s.contains("no such file or directory") && s.contains("exec"))
    {
        Failure::Missing
    } else if s.contains("a password is required")
        || s.contains("a terminal is required")
        || s.contains("sudo: no tty")
    {
        Failure::SudoPassword
    } else if s.contains("permission denied") && (s.contains(".sock") || s.contains("daemon")) {
        Failure::Permission
    } else if s.contains("cannot connect to the docker daemon")
        || s.contains("is the docker daemon running")
        || s.contains("error during connect")
        || s.contains("cannot connect to podman")
        || s.contains("unable to connect to the server")
        || s.contains("connection refused")
        || (s.contains("connection to the server") && s.contains("refused"))
        || s.contains("i/o timeout")
    {
        Failure::Unreachable
    } else {
        Failure::Other
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOCKER: &str = r#"{"Command":"\"true\"","CreatedAt":"2026-12-10 15:26:22 +0000 UTC","HealthStatus":"none","ID":"590eacba39e1bbe25137b875ead20e55a9dd650311c07b63424eebe6838271e8","Image":"alpine:3.21","Labels":"","LocalVolumes":"0","Mounts":"","Names":"tw-stopped","Networks":"bridge","Platform":{"architecture":"amd64","os":"linux"},"Ports":"","RunningFor":"Less than a second ago","Size":"4.1kB (virtual 8.49MB)","State":"created","Status":"Created"}
{"Command":"\"sleep 3600\"","CreatedAt":"2026-12-10 15:26:21 +0000 UTC","HealthStatus":"none","ID":"6335451a2c3bf6bd239438879b24f0f3bbbc017cf75fa658a66fe3b65cb919f7","Image":"alpine:3.21","Labels":"com.docker.compose.project=demo,com.docker.compose.service=web","LocalVolumes":"0","Mounts":"","Names":"tw-alpine","Networks":"bridge","Platform":{"architecture":"amd64","os":"linux"},"Ports":"0.0.0.0:8080->80/tcp","RunningFor":"1 second ago","Size":"4.1kB (virtual 8.49MB)","State":"running","Status":"Up Less than a second"}
not json
{"ID":"old","Names":"/legacy,other/alias","Image":"nginx","Status":"Up 3 hours (Paused)","Labels":"a=b,c"}"#;

    #[test]
    fn reads_docker_ps() {
        let c = docker_ps(DOCKER.as_bytes(), false);
        assert_eq!(c.len(), 3);
        assert_eq!(c[0].name, "tw-stopped");
        assert_eq!(c[0].state, ContainerState::Created);
        assert_eq!(c[1].name, "tw-alpine");
        assert_eq!(c[1].state, ContainerState::Running);
        assert_eq!(c[1].ports, "0.0.0.0:8080->80/tcp");
        assert_eq!(c[1].project.as_deref(), Some("demo"));
        assert_eq!(c[1].service.as_deref(), Some("web"));
        // An old Docker: no `State`, a `/` in front of the name, several names.
        assert_eq!(c[2].name, "legacy");
        assert_eq!(c[2].state, ContainerState::Paused);
        assert_eq!(c[2].project, None);
        assert_eq!(c[1].reference().target, "tw-alpine");
    }

    const PODMAN: &str = r#"[
      {"AutoRemove":false,"Command":["nginx","-g","daemon off;"],"CreatedAt":"2 hours ago",
       "Id":"3c1ba3a8f0e4","Image":"docker.io/library/nginx:latest","IsInfra":false,
       "Labels":{"io.podman.compose.project":"shop","com.docker.compose.service":"web"},
       "Names":["shop_web_1"],"Pod":"","PodName":"",
       "Ports":[{"host_ip":"","container_port":80,"host_port":8080,"range":1,"protocol":"tcp"},
                {"host_ip":"127.0.0.1","container_port":443,"host_port":0,"range":1,"protocol":"tcp"}],
       "State":"running","Status":"Up 2 hours","Created":1700000000},
      {"Id":"infra1","IsInfra":true,"Names":["abc-infra"],"State":"running"},
      {"Id":"dd","Names":["db"],"Image":"postgres","Labels":null,"Ports":null,"State":"exited",
       "Status":"Exited (0) 3 days ago","PodName":"backend"}
    ]"#;

    #[test]
    fn reads_podman_ps() {
        let c = podman_ps(PODMAN.as_bytes(), true).expect("parses");
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].runtime, Runtime::Podman);
        assert_eq!(c[0].name, "shop_web_1");
        assert_eq!(c[0].ports, "0.0.0.0:8080->80/tcp, 443/tcp");
        assert_eq!(c[0].project.as_deref(), Some("shop"));
        assert_eq!(c[0].service.as_deref(), Some("web"));
        assert!(c[0].sudo);
        assert_eq!(c[1].state, ContainerState::Exited);
        assert_eq!(c[1].pod.as_deref(), Some("backend"));
        assert_eq!(podman_ps(b"\n", false), Ok(Vec::new()));
        assert!(podman_ps(b"{}", false).is_err());
    }

    const PODS: &str = r#"{"apiVersion":"v1","kind":"List","items":[
      {"metadata":{"name":"api-7d9f8c6b5-abcde","namespace":"shop",
         "creationTimestamp":"2026-12-01T10:00:00Z",
         "labels":{"app":"api","pod-template-hash":"7d9f8c6b5"},
         "annotations":{"kubectl.kubernetes.io/default-container":"app"},
         "ownerReferences":[{"kind":"ReplicaSet","name":"api-7d9f8c6b5","controller":true}]},
       "spec":{"nodeName":"node-1","containers":[{"name":"proxy","image":"envoy"},{"name":"app","image":"shop/api:1.2"}]},
       "status":{"phase":"Running","containerStatuses":[
         {"name":"app","ready":true,"state":{"running":{"startedAt":"x"}}},
         {"name":"proxy","ready":false,"state":{"waiting":{"reason":"CrashLoopBackOff"}}}]}},
      {"metadata":{"name":"api-7d9f8c6b5-newer","namespace":"shop",
         "creationTimestamp":"2026-12-02T10:00:00Z",
         "labels":{"pod-template-hash":"7d9f8c6b5"},
         "ownerReferences":[{"kind":"ReplicaSet","name":"api-7d9f8c6b5","controller":true}]},
       "spec":{"containers":[{"name":"app","image":"shop/api:1.2"}]},
       "status":{"phase":"Running","containerStatuses":[{"name":"app","ready":true,"state":{"running":{}}}]}},
      {"metadata":{"name":"db-0","namespace":"shop","deletionTimestamp":"2026-12-03T00:00:00Z",
         "ownerReferences":[{"kind":"StatefulSet","name":"db","controller":true}]},
       "spec":{"containers":[{"name":"pg","image":"postgres"}]},
       "status":{"phase":"Running"}},
      {"metadata":{"namespace":"broken"}},
      {"metadata":{"name":"lonely","namespace":"default"},"spec":{},"status":{}}
    ]}"#;

    #[test]
    fn reads_pods() {
        let p = pods(PODS.as_bytes()).expect("parses");
        assert_eq!(p.len(), 4);
        let api = &p[0];
        assert_eq!(api.phase, "Running");
        assert_eq!(api.node.as_deref(), Some("node-1"));
        assert_eq!(
            api.workload,
            Some(Workload {
                kind: "Deployment".into(),
                name: "api".into()
            })
        );
        assert_eq!(api.containers.len(), 2);
        assert!(!api.containers[0].default && !api.containers[0].running);
        assert!(api.containers[1].default && api.containers[1].ready);
        assert!(p[2].terminating);
        assert_eq!(
            p[2].workload.as_ref().map(|w| w.kind.as_str()),
            Some("StatefulSet")
        );
        assert!(p[3].containers.is_empty() && p[3].workload.is_none());
        let r = api.reference(Some("prod"), Some("app"));
        assert_eq!(r.label, "api-7d9f8c6b5-abcde/app");
        assert!(r.validate().is_ok());
        assert!(pods(b"not json").is_err());
    }

    #[test]
    fn picks_the_newest_running_pod_of_a_workload() {
        let p = pods(PODS.as_bytes()).expect("parses");
        let deployment = Workload {
            kind: "Deployment".into(),
            name: "api".into(),
        };
        let picked = pick_pod(&p, &deployment, Some("app")).map(|p| p.name.as_str());
        assert_eq!(picked, Some("api-7d9f8c6b5-newer"));
        // The proxy only runs in neither.
        assert_eq!(pick_pod(&p, &deployment, Some("proxy")), None);
        // A pod being deleted is not taken.
        let sts = Workload {
            kind: "StatefulSet".into(),
            name: "db".into(),
        };
        assert_eq!(pick_pod(&p, &sts, None), None);
    }

    #[test]
    fn reads_names_and_contexts() {
        assert_eq!(
            names(
                b"namespace/default\nnamespace/shop\n\nnamespace/shop\n",
                "namespace/"
            ),
            ["default", "shop"]
        );
        let k = kube_contexts(b"kind-dev\nprod\n", b"prod\n");
        assert_eq!(k.current.as_deref(), Some("prod"));
        assert_eq!(kube_contexts(b"a\n", b"").current, None);
        assert_eq!(kube_contexts(b"a\n", b"gone\n").current, None);
    }

    #[test]
    fn reads_failures() {
        let f = |code, s: &str| failure(code, s.as_bytes());
        assert_eq!(
            f(Some(127), "bash: docker: command not found"),
            Failure::Missing
        );
        assert_eq!(
            f(
                Some(1),
                "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock"
            ),
            Failure::Permission
        );
        assert_eq!(
            f(
                Some(1),
                "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?"
            ),
            Failure::Unreachable
        );
        assert_eq!(
            f(Some(1), "sudo: a password is required"),
            Failure::SudoPassword
        );
        assert_eq!(
            f(
                Some(1),
                "The connection to the server localhost:8080 was refused - did you specify the right host or port?"
            ),
            Failure::Unreachable
        );
        assert_eq!(f(Some(1), "Error: unknown flag: --format"), Failure::Other);
        assert_eq!(
            f(
                Some(1),
                "Unable to connect to the server: dial tcp: i/o timeout"
            ),
            Failure::Unreachable
        );
        assert_eq!(
            message(b"  \n", b"first\n\nsecond\nthird\nfourth"),
            "first\nsecond\nthird"
        );
    }

    #[test]
    fn never_panics_and_bounds_fields() {
        let long = format!(r#"{{"ID":"x","Names":"{}"}}"#, "é".repeat(2000));
        let c = docker_ps(long.as_bytes(), false);
        assert!(c[0].name.len() <= MAX_FIELD);
        for junk in [&b"\xff\xfe"[..], b"[1,2]", b"{\"items\":[1,null,{}]}", b""] {
            let _ = docker_ps(junk, false);
            let _ = podman_ps(junk, false);
            let _ = pods(junk);
            let _ = names(junk, "x/");
        }
    }
}
