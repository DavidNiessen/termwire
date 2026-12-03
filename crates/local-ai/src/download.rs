// SPDX-License-Identifier: GPL-3.0-or-later
//! Downloading the pinned model files: the shared, verifying downloader of the
//! `verified-download` crate (HTTPS only, allow-listed hosts checked on every redirect,
//! resumable, SHA-256 and size verified, cancellable), with the hosts the model catalog uses.

pub(crate) use verified_download::verify_file;
pub use verified_download::{
    DownloadSpec, Downloader, GITHUB_RELEASE_HOSTS, MAX_REDIRECTS, Progress, UrlPolicy, part_path,
};

use crate::catalog::ModelEntry;
use crate::error::Result;

/// Exact hosts Hugging Face serves model files from (documentation; all are also covered by the
/// suffix rules below).
const HF_EXACT_HOSTS: &[&str] = &[
    "huggingface.co",
    "hf.co",
    "cdn-lfs.huggingface.co",
    "cdn-lfs-us-1.huggingface.co",
    "cdn-lfs-eu-1.huggingface.co",
    "cdn-lfs.hf.co",
    "cdn-lfs-us-1.hf.co",
    "cdn-lfs-eu-1.hf.co",
    "cas-bridge.xethub.hf.co",
];

/// Domains (and all their subdomains) operated by Hugging Face. Downloads are redirected to
/// CDN hosts such as `us.aws.cdn.hf.co` or `cas-bridge.xethub.hf.co` whose exact names change
/// over time, so subdomains of these two registrable domains are accepted.
const HF_DOMAIN_SUFFIXES: &[&str] = &["huggingface.co", "hf.co"];

/// Hugging Face and its CDNs, HTTPS only.
pub fn hugging_face_policy() -> UrlPolicy {
    UrlPolicy::new(HF_EXACT_HOSTS, HF_DOMAIN_SUFFIXES)
}

/// The policy for the pinned model catalog: the project's GitHub release mirror and Hugging
/// Face with its CDNs, HTTPS only.
pub fn catalog_policy() -> UrlPolicy {
    let exact: Vec<&str> = HF_EXACT_HOSTS
        .iter()
        .chain(GITHUB_RELEASE_HOSTS)
        .copied()
        .collect();
    UrlPolicy::new(&exact, HF_DOMAIN_SUFFIXES)
}

/// A downloader for the catalog's sources (GitHub release mirror, Hugging Face), sending the
/// generic `User-Agent` `local-ai/<version>`.
pub fn catalog_downloader() -> Result<Downloader> {
    Ok(Downloader::new(
        catalog_policy(),
        concat!("local-ai/", env!("CARGO_PKG_VERSION")),
    )?)
}

impl From<&ModelEntry> for DownloadSpec {
    fn from(m: &ModelEntry) -> Self {
        Self {
            url: m.url(),
            size: m.size,
            sha256: m.sha256.to_owned(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use url::Url;

    #[test]
    fn hugging_face_policy_rules() {
        let p = hugging_face_policy();
        let ok = |u: &str| p.check(&Url::parse(u).expect("url")).is_ok();
        assert!(ok("https://huggingface.co/Qwen/x/resolve/abc/f.gguf"));
        assert!(ok("https://cdn-lfs.huggingface.co/x"));
        assert!(ok("https://cdn-lfs-us-1.hf.co/x"));
        assert!(ok("https://cas-bridge.xethub.hf.co/x?sig=1"));
        assert!(ok("https://us.aws.cdn.hf.co/xet-bridge-us/abc"));
        assert!(
            !ok("https://github.com/x"),
            "the mirror is in the catalog policy only"
        );
        assert!(!ok("http://huggingface.co/x"));
        assert!(!ok("https://huggingface.co.evil.com/x"));
        assert!(!ok("https://evil-hf.co/x"));
    }

    #[test]
    fn catalog_policy_adds_the_release_mirror() {
        let p = catalog_policy();
        let ok = |u: &str| p.check(&Url::parse(u).expect("url")).is_ok();
        assert!(ok(
            "https://github.com/DavidNiessen/termwire/releases/download/models-v1/x"
        ));
        assert!(ok("https://release-assets.githubusercontent.com/x"));
        assert!(ok("https://huggingface.co/x"));
        assert!(!ok("https://raw.githubusercontent.com/x"));
        assert!(!ok("https://gist.githubusercontent.com/x"));
    }
}
