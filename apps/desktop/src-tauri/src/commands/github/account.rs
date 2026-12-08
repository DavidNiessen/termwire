// SPDX-License-Identifier: GPL-3.0-or-later
//! The user's own side of GitHub: the repositories their account can reach (to clone one).

use serde::{Deserialize, Serialize};
use specta::Type;

use super::{Gh, check_host, gh};
use crate::error::CmdResult;

/// A repository the account can reach.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MyRepo {
    pub owner: String,
    pub name: String,
    pub description: Option<String>,
    pub private: bool,
    pub fork: bool,
    pub archived: bool,
    /// When it was last pushed to (ISO 8601).
    pub pushed_at: Option<String>,
}

/// The repositories of an account, most recently pushed to first.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MyRepos {
    /// Who the GitHub CLI is logged in as on the host.
    pub login: String,
    pub repos: Vec<MyRepo>,
    /// How many there are; more than `repos` holds when there are over [`MAX_REPOS`].
    pub total: u32,
}

/// The most repositories read (five pages).
const MAX_REPOS: usize = 500;

/// Owned ones, those the user collaborates on, and those of their organizations.
const REPOS_QUERY: &str = r"
query($after: String) {
  viewer {
    login
    repositories(
      first: 100, after: $after,
      affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER],
      ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER],
      orderBy: { field: PUSHED_AT, direction: DESC }
    ) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes { owner { login } name description isPrivate isFork isArchived pushedAt }
    }
  }
}";

#[derive(Deserialize)]
struct ReposData {
    viewer: Viewer,
}

#[derive(Deserialize)]
struct Viewer {
    login: String,
    repositories: RepoPage,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RepoPage {
    total_count: u32,
    page_info: PageInfo,
    #[serde(default)]
    nodes: Vec<Option<RawRepo>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageInfo {
    has_next_page: bool,
    end_cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRepo {
    owner: Owner,
    name: String,
    description: Option<String>,
    is_private: bool,
    is_fork: bool,
    is_archived: bool,
    pushed_at: Option<String>,
}

#[derive(Deserialize)]
struct Owner {
    login: String,
}

async fn my_repos(gh: &Gh, host: &str) -> CmdResult<MyRepos> {
    check_host(host)?;
    let mut after: Option<String> = None;
    let mut repos = Vec::new();
    loop {
        let data: ReposData = gh
            .graphql(host, REPOS_QUERY, serde_json::json!({ "after": after }))
            .await?;
        let page = data.viewer.repositories;
        repos.extend(page.nodes.into_iter().flatten().map(|r| MyRepo {
            owner: r.owner.login,
            name: r.name,
            description: r.description.filter(|d| !d.trim().is_empty()),
            private: r.is_private,
            fork: r.is_fork,
            archived: r.is_archived,
            pushed_at: r.pushed_at,
        }));
        let next = page
            .page_info
            .end_cursor
            .filter(|_| page.page_info.has_next_page);
        if repos.len() >= MAX_REPOS || next.is_none() || next == after {
            repos.truncate(MAX_REPOS);
            return Ok(MyRepos {
                login: data.viewer.login,
                repos,
                total: page.total_count,
            });
        }
        after = next;
    }
}

/// The repositories the account logged in on `host` can reach (its own, those it collaborates
/// on and those of its organizations), most recently pushed to first; at most 500.
#[tauri::command]
#[specta::specta]
pub async fn github_my_repos(host: String) -> CmdResult<MyRepos> {
    my_repos(&gh()?, &host).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn fake_gh(dir: &std::path::Path, answer: &str) -> Gh {
        use std::os::unix::fs::PermissionsExt as _;
        let path = dir.join("gh");
        let script = format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" >> '{0}/args'\ncat >> '{0}/input'\nprintf '%s' '{answer}'\n",
            dir.display()
        );
        std::fs::write(&path, script).expect("script");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("mode");
        super::super::gh_at(&path)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reads_the_repositories_of_an_account() {
        let dir = tempfile::tempdir().expect("temp dir");
        let answer = r#"{"data":{"viewer":{"login":"you","repositories":{"totalCount":2,
            "pageInfo":{"hasNextPage":false,"endCursor":"c1"},
            "nodes":[{"owner":{"login":"you"},"name":"site","description":" ","isPrivate":false,
              "isFork":false,"isArchived":false,"pushedAt":"2026-03-01T09:00:00Z"},
              null,
              {"owner":{"login":"acme"},"name":"api","description":"The API","isPrivate":true,
              "isFork":true,"isArchived":true,"pushedAt":null}]}}}}"#;
        let gh = fake_gh(dir.path(), answer);
        let mine = my_repos(&gh, "github.com").await.expect("repos");
        assert_eq!(mine.login, "you");
        assert_eq!(mine.total, 2);
        assert_eq!(
            mine.repos,
            vec![
                MyRepo {
                    owner: "you".into(),
                    name: "site".into(),
                    description: None,
                    private: false,
                    fork: false,
                    archived: false,
                    pushed_at: Some("2026-03-01T09:00:00Z".into()),
                },
                MyRepo {
                    owner: "acme".into(),
                    name: "api".into(),
                    description: Some("The API".into()),
                    private: true,
                    fork: true,
                    archived: true,
                    pushed_at: None,
                },
            ]
        );
        let args = std::fs::read_to_string(dir.path().join("args")).expect("args");
        assert!(args.contains("graphql\n--hostname\ngithub.com\n"), "{args}");
        let input = std::fs::read_to_string(dir.path().join("input")).expect("input");
        assert!(input.contains(r#""after":null"#), "{input}");
        assert!(my_repos(&gh, "evil host").await.is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reads_page_after_page_up_to_the_limit() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().expect("temp dir");
        let node = r#"{"owner":{"login":"you"},"name":"r","description":null,"isPrivate":false,"isFork":false,"isArchived":false,"pushedAt":null}"#;
        let nodes = vec![node; 100].join(",");
        let page = |cursor: &str| {
            format!(
                r#"{{"data":{{"viewer":{{"login":"you","repositories":{{"totalCount":900,"pageInfo":{{"hasNextPage":true,"endCursor":"{cursor}"}},"nodes":[{nodes}]}}}}}}}}"#
            )
        };
        // Each call answers with a cursor of its own: reading stops at five pages.
        std::fs::write(dir.path().join("page"), page("$n")).expect("page");
        let path = dir.path().join("gh");
        let script = format!(
            "#!/bin/sh\ncat > /dev/null\necho x >> '{0}/calls'\nn=$(wc -l < '{0}/calls')\nsed \"s/\\$n/c$n/\" '{0}/page'\n",
            dir.path().display()
        );
        std::fs::write(&path, script).expect("script");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("mode");
        let mine = my_repos(&super::super::gh_at(&path), "github.com")
            .await
            .expect("repos");
        assert_eq!(mine.total, 900);
        assert_eq!(mine.repos.len(), MAX_REPOS);
        let calls = std::fs::read_to_string(dir.path().join("calls")).expect("calls");
        assert_eq!(calls.lines().count(), 5);

        // The same cursor again would never end: reading stops there.
        let same = fake_gh(dir.path(), &page("same"));
        assert_eq!(
            my_repos(&same, "github.com")
                .await
                .expect("repos")
                .repos
                .len(),
            200
        );
    }
}
