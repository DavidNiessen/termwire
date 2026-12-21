// SPDX-License-Identifier: GPL-3.0-or-later
//! The user's own side of GitHub: the repositories their account can reach (to clone one),
//! where they may create repositories, creating one (to publish a local repository) and
//! forking one.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::pulls::GitHubRepo;
use super::{Gh, check_host, check_name, encode_segment, gh};
use crate::error::{CmdError, CmdResult};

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
    my_repos(&gh().await?, &host).await
}

/// Where the account may create repositories.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitHubOwners {
    /// The account itself.
    pub login: String,
    /// Its organizations that let it create repositories, by name.
    pub orgs: Vec<String>,
}

const OWNERS_QUERY: &str = r"
query {
  viewer {
    login
    organizations(first: 100) { nodes { login viewerCanCreateRepositories } }
  }
}";

#[derive(Deserialize)]
struct OwnersData {
    viewer: OwnersViewer,
}

#[derive(Deserialize)]
struct OwnersViewer {
    login: String,
    organizations: OrgNodes,
}

#[derive(Deserialize)]
struct OrgNodes {
    #[serde(default)]
    nodes: Vec<Option<RawOrg>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawOrg {
    login: String,
    viewer_can_create_repositories: bool,
}

async fn owners(gh: &Gh, host: &str) -> CmdResult<GitHubOwners> {
    check_host(host)?;
    let data: OwnersData = gh
        .graphql(host, OWNERS_QUERY, serde_json::json!({}))
        .await?;
    let mut orgs: Vec<String> = data
        .viewer
        .organizations
        .nodes
        .into_iter()
        .flatten()
        .filter(|o| o.viewer_can_create_repositories)
        .map(|o| o.login)
        .collect();
    orgs.sort_by_key(|o| o.to_lowercase());
    Ok(GitHubOwners {
        login: data.viewer.login,
        orgs,
    })
}

/// The account logged in on `host` and the organizations it may create repositories in.
#[tauri::command]
#[specta::specta]
pub async fn github_owners(host: String) -> CmdResult<GitHubOwners> {
    owners(&gh().await?, &host).await
}

/// A repository to create.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NewRepo {
    /// The organization to create it in; `None`: the account's own.
    pub org: Option<String>,
    pub name: String,
    pub description: String,
    pub private: bool,
}

/// A repository just created.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CreatedRepo {
    pub owner: String,
    pub name: String,
    pub url: String,
}

/// A repository as the REST API writes it (snake case).
#[derive(Deserialize)]
struct RestRepo {
    owner: Owner,
    name: String,
    html_url: String,
}

/// The longest description GitHub keeps.
const MAX_DESCRIPTION: usize = 350;

fn create_request(r: &NewRepo) -> CmdResult<(String, serde_json::Value)> {
    let name = check_name(r.name.trim())?;
    if name.to_ascii_lowercase().ends_with(".git") {
        return Err(CmdError::invalid("a repository name cannot end in .git"));
    }
    let path = match r.org.as_deref() {
        Some(org) => format!("orgs/{}/repos", encode_segment(check_name(org)?)),
        None => "user/repos".to_owned(),
    };
    // One line, as GitHub shows it.
    let description: String = r
        .description
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_DESCRIPTION)
        .collect();
    // Empty: the local repository's history is pushed into it.
    let body = serde_json::json!({
        "name": name,
        "description": description,
        "private": r.private,
        "auto_init": false,
    });
    Ok((path, body))
}

async fn create_repo(gh: &Gh, host: &str, r: &NewRepo) -> CmdResult<CreatedRepo> {
    check_host(host)?;
    let (path, body) = create_request(r)?;
    let made: RestRepo = gh.api(host, "POST", &path, Some(&body)).await?;
    Ok(CreatedRepo {
        owner: made.owner.login,
        name: made.name,
        url: made.html_url,
    })
}

/// Creates an empty repository on `host`, for the account or one of its organizations.
#[tauri::command]
#[specta::specta]
pub async fn github_create_repo(host: String, repo: NewRepo) -> CmdResult<CreatedRepo> {
    create_repo(&gh().await?, &host, &repo).await
}

/// Where a fork goes.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForkRequest {
    /// The organization to fork into; `None`: the account itself.
    pub org: Option<String>,
    /// Its name; `None`: the repository's.
    pub name: Option<String>,
}

fn fork_request(repo: &GitHubRepo, f: &ForkRequest) -> CmdResult<(String, serde_json::Value)> {
    let (_, owner, name) = repo.checked()?;
    let path = format!("repos/{owner}/{name}/forks");
    let mut body = serde_json::json!({ "default_branch_only": false });
    if let Some(org) = f.org.as_deref() {
        body["organization"] = check_name(org)?.into();
    }
    if let Some(new) = f.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
        if new.to_ascii_lowercase().ends_with(".git") {
            return Err(CmdError::invalid("a repository name cannot end in .git"));
        }
        body["name"] = check_name(new)?.into();
    }
    Ok((path, body))
}

async fn fork(gh: &Gh, repo: &GitHubRepo, f: &ForkRequest) -> CmdResult<CreatedRepo> {
    let (path, body) = fork_request(repo, f)?;
    let made: RestRepo = gh.api(&repo.host, "POST", &path, Some(&body)).await?;
    Ok(CreatedRepo {
        owner: made.owner.login,
        name: made.name,
        url: made.html_url,
    })
}

/// Forks `repo` for the account (or into one of its organizations). When it has a fork there
/// already, GitHub answers with that one. GitHub copies the repository in the background: its
/// commits may take a moment to be there.
#[tauri::command]
#[specta::specta]
pub async fn github_fork(repo: GitHubRepo, fork_to: ForkRequest) -> CmdResult<CreatedRepo> {
    fork(&gh().await?, &repo, &fork_to).await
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

    fn new_repo(org: Option<&str>, name: &str) -> NewRepo {
        NewRepo {
            org: org.map(str::to_owned),
            name: name.into(),
            description: "  A   site\nfor me ".into(),
            private: true,
        }
    }

    #[test]
    fn builds_new_repositories() {
        let (path, body) = create_request(&new_repo(None, " site ")).expect("mine");
        assert_eq!(path, "user/repos");
        assert_eq!(
            body,
            serde_json::json!({
                "name": "site", "description": "A site for me", "private": true, "auto_init": false
            })
        );
        let (path, _) = create_request(&new_repo(Some("acme"), "api")).expect("org");
        assert_eq!(path, "orgs/acme/repos");
        assert!(create_request(&new_repo(None, "my site")).is_err());
        assert!(create_request(&new_repo(None, "site.git")).is_err());
        assert!(create_request(&new_repo(None, "..")).is_err());
        assert!(create_request(&new_repo(Some("../x"), "api")).is_err());
        let long = NewRepo {
            description: "x".repeat(1000),
            ..new_repo(None, "site")
        };
        let (_, body) = create_request(&long).expect("long");
        assert_eq!(
            body["description"].as_str().map(str::len),
            Some(MAX_DESCRIPTION)
        );
    }

    #[test]
    fn builds_forks() {
        let site = GitHubRepo {
            host: "github.com".into(),
            owner: "ana".into(),
            name: "site".into(),
        };
        let f = |org: Option<&str>, name: Option<&str>| ForkRequest {
            org: org.map(str::to_owned),
            name: name.map(str::to_owned),
        };
        let (path, body) = fork_request(&site, &f(None, None)).expect("mine");
        assert_eq!(path, "repos/ana/site/forks");
        assert_eq!(body, serde_json::json!({ "default_branch_only": false }));
        let (_, body) = fork_request(&site, &f(Some("acme"), Some(" site-fork "))).expect("org");
        assert_eq!(
            body,
            serde_json::json!({
                "default_branch_only": false, "organization": "acme", "name": "site-fork"
            })
        );
        // An empty name keeps the repository's.
        let (_, body) = fork_request(&site, &f(None, Some(" "))).expect("blank");
        assert!(body.get("name").is_none());
        assert!(fork_request(&site, &f(None, Some("a b"))).is_err());
        assert!(fork_request(&site, &f(None, Some("x.git"))).is_err());
        assert!(fork_request(&site, &f(Some("a/b"), None)).is_err());
        let bad = GitHubRepo {
            owner: "../x".into(),
            ..site
        };
        assert!(fork_request(&bad, &f(None, None)).is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn creates_repositories_where_it_may() {
        let dir = tempfile::tempdir().expect("temp dir");
        let gh = fake_gh(
            dir.path(),
            r#"{"data":{"viewer":{"login":"you","organizations":{"nodes":[
                {"login":"zeta","viewerCanCreateRepositories":true},null,
                {"login":"Acme","viewerCanCreateRepositories":true},
                {"login":"readonly","viewerCanCreateRepositories":false}]}}}}"#,
        );
        assert_eq!(
            owners(&gh, "github.com").await.expect("owners"),
            GitHubOwners {
                login: "you".into(),
                orgs: vec!["Acme".into(), "zeta".into()],
            }
        );

        let _ = std::fs::remove_file(dir.path().join("args"));
        let _ = std::fs::remove_file(dir.path().join("input"));
        let gh = fake_gh(
            dir.path(),
            r#"{"owner":{"login":"acme"},"name":"api","html_url":"https://github.com/acme/api"}"#,
        );
        let made = create_repo(&gh, "github.com", &new_repo(Some("acme"), "api"))
            .await
            .expect("created");
        assert_eq!(
            made,
            CreatedRepo {
                owner: "acme".into(),
                name: "api".into(),
                url: "https://github.com/acme/api".into(),
            }
        );
        let args = std::fs::read_to_string(dir.path().join("args")).expect("args");
        assert!(args.contains("--method\nPOST\n"), "{args}");
        assert!(args.contains("orgs/acme/repos\n"), "{args}");
        let input = std::fs::read_to_string(dir.path().join("input")).expect("input");
        assert!(input.contains(r#""auto_init":false"#), "{input}");

        let _ = std::fs::remove_file(dir.path().join("args"));
        let site = GitHubRepo {
            host: "github.com".into(),
            owner: "ana".into(),
            name: "site".into(),
        };
        let forked = fork(
            &gh,
            &site,
            &ForkRequest {
                org: Some("acme".into()),
                name: None,
            },
        )
        .await
        .expect("forked");
        assert_eq!(forked.owner, "acme");
        let args = std::fs::read_to_string(dir.path().join("args")).expect("args");
        assert!(args.contains("repos/ana/site/forks\n"), "{args}");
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
