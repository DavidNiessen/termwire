// SPDX-License-Identifier: GPL-3.0-or-later
#![no_main]
use container_engine::parse as p;
use libfuzzer_sys::fuzz_target;

// What `docker ps`, `podman ps` and `kubectl` print on a (possibly hostile) host.
fuzz_target!(|data: &[u8]| {
    let _ = p::docker_ps(data, false);
    let _ = p::podman_ps(data, false);
    if let Ok(pods) = p::pods(data) {
        for pod in &pods {
            let _ = pod.reference(None, pod.containers.first().map(|c| c.name.as_str()));
            if let Some(w) = &pod.workload {
                let _ = p::pick_pod(&pods, w, None);
            }
        }
    }
    let _ = p::names(data, "namespace/");
    let _ = p::kube_contexts(data, data);
    let _ = p::failure(Some(1), data);
    let _ = p::message(data, data);
});
