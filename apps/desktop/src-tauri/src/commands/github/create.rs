// SPDX-License-Identifier: GPL-3.0-or-later
//! Opening pull requests: what a repository is on GitHub (its default branch, the repository it
//! is a fork of, whether the user can push to it, its pull request templates), the branches a
//! pull request can go into, the open pull request a branch may already have, and creating one.
//! What the branch would bring is compared locally ([`crate::commands::git::history::git_compare`]).

use serde::{Deserialize, Serialize};
use specta::Type;

use super::pulls::GitHubRepo;
use super::{Gh, check_name, encode_segment, gh};
use crate::commands::git::check_branch_name;
use crate::error::{CmdError, CmdResult};

/// A repository as a pull request needs it.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepoInfo {
    /// The repository, its owner and name as GitHub writes them.
    pub repo: GitHubRepo,
    pub url: String,
    /// `None` for an empty repository.
    pub default_branch: Option<String>,
    /// The user may push to it (write access or more).
    pub can_push: bool,
    /// The repository it is a fork of.
    pub parent: Option<GitHubRepo>,
    /// Its pull request templates, the default one (`.github/pull_request_template.md`) first.
    pub templates: Vec<PullTemplate>,
}

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullTemplate {
    pub filename: String,
    pub body: String,
}

const INFO_QUERY: &str = r"
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    owner { login }
    name
    url
    viewerPermission
    defaultBranchRef { name }
    parent { owner { login } name }
    pullRequestTemplates { filename body }
  }
}";

#[derive(Deserialize)]
struct InfoData {
    repository: Option<RawRepo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRepo {
    owner: Login,
    name: String,
    url: String,
    viewer_permission: Option<String>,
    default_branch_ref: Option<Name>,
    parent: Option<RawParent>,
    #[serde(default)]
    pull_request_templates: Option<Vec<RawTemplate>>,
}

#[derive(Deserialize)]
struct RawParent {
    owner: Login,
    name: String,
}

#[derive(Deserialize)]
struct RawTemplate {
    filename: Option<String>,
    body: Option<String>,
}

#[derive(Deserialize)]
struct Login {
    login: String,
}

#[derive(Deserialize)]
struct Name {
    name: String,
}

/// The default template (`pull_request_template.md`, any case, in any of the places GitHub
/// looks) before the others, which a pull request only gets through `?template=`.
fn template_order(filename: &str) -> (bool, String) {
    let base = filename.rsplit('/').next().unwrap_or(filename);
    let default = base.eq_ignore_ascii_case("pull_request_template.md")
        || base.eq_ignore_ascii_case("pull_request_template");
    (!default, filename.to_ascii_lowercase())
}

fn info_of(host: &str, data: InfoData) -> CmdResult<GitHubRepoInfo> {
    let r = data
        .repository
        .ok_or_else(|| CmdError::not_found("the repository is not on GitHub"))?;
    let mut templates: Vec<PullTemplate> = r
        .pull_request_templates
        .unwrap_or_default()
        .into_iter()
        .filter_map(|t| {
            Some(PullTemplate {
                filename: t.filename?,
                body: t.body.unwrap_or_default(),
            })
        })
        .collect();
    templates.sort_by_cached_key(|t| template_order(&t.filename));
    Ok(GitHubRepoInfo {
        repo: GitHubRepo {
            host: host.to_owned(),
            owner: r.owner.login,
            name: r.name,
        },
        url: r.url,
        default_branch: r.default_branch_ref.map(|b| b.name),
        can_push: matches!(
            r.viewer_permission.as_deref(),
            Some("ADMIN" | "MAINTAIN" | "WRITE")
        ),
        parent: r.parent.map(|p| GitHubRepo {
            host: host.to_owned(),
            owner: p.owner.login,
            name: p.name,
        }),
        templates,
    })
}

/// What `repo` is on GitHub, for opening a pull request.
#[tauri::command]
#[specta::specta]
pub async fn github_repo_info(repo: GitHubRepo) -> CmdResult<GitHubRepoInfo> {
    let (host, owner, name) = repo.checked()?;
    let data = gh()
        .await?
        .graphql(
            host,
            INFO_QUERY,
            serde_json::json!({ "owner": owner, "name": name }),
        )
        .await?;
    info_of(host, data)
}

// --- Branches -----------------------------------------------------------------------------------

/// Branches of a repository, those with the latest commits first.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitHubBranches {
    pub names: Vec<String>,
    /// How many match in all.
    pub total: u32,
}

const BRANCHES_QUERY: &str = r#"
query($owner: String!, $name: String!, $query: String) {
  repository(owner: $owner, name: $name) {
    refs(refPrefix: "refs/heads/", first: 100, query: $query,
         orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) {
      totalCount
      nodes { name }
    }
  }
}"#;

#[derive(Deserialize)]
struct BranchesData {
    repository: Option<BranchesRepo>,
}

#[derive(Deserialize)]
struct BranchesRepo {
    refs: Option<BranchRefs>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BranchRefs {
    total_count: u32,
    nodes: Vec<Option<Name>>,
}

/// Up to 100 branches of `repo` whose names contain `text` (all with an empty one).
#[tauri::command]
#[specta::specta]
pub async fn github_branches(repo: GitHubRepo, text: String) -> CmdResult<GitHubBranches> {
    let (host, owner, name) = repo.checked()?;
    let text = text.trim();
    let query = (!text.is_empty()).then(|| text.chars().take(200).collect::<String>());
    let data: BranchesData = gh()
        .await?
        .graphql(
            host,
            BRANCHES_QUERY,
            serde_json::json!({ "owner": owner, "name": name, "query": query }),
        )
        .await?;
    let refs = data
        .repository
        .ok_or_else(|| CmdError::not_found("the repository is not on GitHub"))?
        .refs;
    Ok(refs.map_or(
        GitHubBranches {
            names: Vec::new(),
            total: 0,
        },
        |r| GitHubBranches {
            names: r.nodes.into_iter().flatten().map(|n| n.name).collect(),
            total: r.total_count,
        },
    ))
}

// --- Creating -----------------------------------------------------------------------------------

/// A pull request, as far as linking to it goes.
#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullRef {
    pub number: u32,
    pub title: String,
    #[serde(alias = "html_url")]
    pub url: String,
    #[serde(default)]
    pub draft: bool,
}

/// What `head` is called in a pull request into another repository than its own: `owner:branch`.
fn head_spec(head_owner: Option<&str>, branch: &str) -> CmdResult<String> {
    check_branch_name(branch)?;
    Ok(match head_owner {
        Some(owner) => format!("{}:{branch}", check_name(owner)?),
        None => branch.to_owned(),
    })
}

async fn open_pull_of(
    gh: &Gh,
    repo: &GitHubRepo,
    head_owner: &str,
    branch: &str,
) -> CmdResult<Option<PullRef>> {
    let (host, owner, name) = repo.checked()?;
    let head = head_spec(Some(head_owner), branch)?;
    let path = format!(
        "repos/{owner}/{name}/pulls?state=open&per_page=1&head={}",
        encode_segment(&head)
    );
    let list: Vec<PullRef> = gh.api(host, "GET", &path, None).await?;
    Ok(list.into_iter().next())
}

/// The open pull request of branch `branch` of `head_owner`'s repository into `repo`, if there
/// is one.
#[tauri::command]
#[specta::specta]
pub async fn github_open_pull_of(
    repo: GitHubRepo,
    head_owner: String,
    branch: String,
) -> CmdResult<Option<PullRef>> {
    open_pull_of(&gh().await?, &repo, &head_owner, &branch).await
}

/// A pull request to open.
#[derive(Debug, Clone, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NewPull {
    /// The branch it goes into.
    pub base: String,
    /// The branch with the changes.
    pub head: String,
    /// Whose repository `head` is in, when it is not `repo` (a fork).
    pub head_owner: Option<String>,
    pub title: String,
    pub body: String,
    pub draft: bool,
}

/// Longest title and description GitHub takes.
const MAX_TITLE: usize = 256;
const MAX_BODY: usize = 65_536;

fn create_body(new: &NewPull) -> CmdResult<serde_json::Value> {
    check_branch_name(&new.base)?;
    let title = new.title.trim();
    if title.is_empty() {
        return Err(CmdError::invalid("a pull request needs a title"));
    }
    if title.chars().count() > MAX_TITLE {
        return Err(CmdError::invalid("the title is too long"));
    }
    if new.body.chars().count() > MAX_BODY {
        return Err(CmdError::invalid("the description is too long"));
    }
    let mut body = serde_json::json!({
        "title": title,
        "head": head_spec(new.head_owner.as_deref(), &new.head)?,
        "base": new.base,
        "body": new.body,
        "draft": new.draft,
    });
    // From a fork, the repository's maintainers may push to the branch (GitHub's default).
    if new.head_owner.is_some() {
        body["maintainer_can_modify"] = serde_json::Value::Bool(true);
    }
    Ok(body)
}

async fn create_pull(gh: &Gh, repo: &GitHubRepo, new: &NewPull) -> CmdResult<PullRef> {
    let (host, owner, name) = repo.checked()?;
    let body = create_body(new)?;
    gh.api(
        host,
        "POST",
        &format!("repos/{owner}/{name}/pulls"),
        Some(&body),
    )
    .await
}

/// Opens pull request `pull` in `repo`; its branch must be on GitHub already.
#[tauri::command]
#[specta::specta]
pub async fn github_create_pull(repo: GitHubRepo, pull: NewPull) -> CmdResult<PullRef> {
    create_pull(&gh().await?, &repo, &pull).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;

    fn new(head_owner: Option<&str>) -> NewPull {
        NewPull {
            base: "main".into(),
            head: "feature/dark-mode".into(),
            head_owner: head_owner.map(str::to_owned),
            title: "  Add a dark mode ".into(),
            body: "Closes #4".into(),
            draft: true,
        }
    }

    #[test]
    fn builds_the_request() {
        let body = create_body(&new(None)).expect("body");
        assert_eq!(
            body,
            serde_json::json!({
                "title": "Add a dark mode",
                "head": "feature/dark-mode",
                "base": "main",
                "body": "Closes #4",
                "draft": true,
            })
        );
        let body = create_body(&new(Some("ana"))).expect("fork");
        assert_eq!(body["head"], "ana:feature/dark-mode");
        assert_eq!(body["maintainer_can_modify"], true);
        // Checked first.
        let mut bad = new(None);
        bad.title = "  ".into();
        assert!(create_body(&bad).is_err());
        let mut bad = new(None);
        bad.base = "--force".into();
        assert!(create_body(&bad).is_err());
        assert!(create_body(&new(Some("a b"))).is_err());
        let mut bad = new(None);
        bad.title = "x".repeat(MAX_TITLE + 1);
        assert!(create_body(&bad).is_err());
    }

    #[test]
    fn reads_a_repository() {
        let data: InfoData = serde_json::from_str(
            r#"{"repository":{"owner":{"login":"Ana"},"name":"Site","url":"https://github.com/Ana/Site",
                "viewerPermission":"READ","defaultBranchRef":{"name":"main"},
                "parent":{"owner":{"login":"you"},"name":"site"},
                "pullRequestTemplates":[
                  {"filename":".github/PULL_REQUEST_TEMPLATE/bug.md","body":"Bug"},
                  {"filename":".github/pull_request_template.md","body":"Default"},
                  {"filename":null,"body":"?"}]}}"#,
        )
        .expect("json");
        let info = info_of("github.com", data).expect("info");
        assert_eq!(info.repo.owner, "Ana");
        assert!(!info.can_push);
        assert_eq!(info.default_branch.as_deref(), Some("main"));
        assert_eq!(info.parent.map(|p| p.name), Some("site".to_owned()));
        let names: Vec<&str> = info.templates.iter().map(|t| t.body.as_str()).collect();
        assert_eq!(names, vec!["Default", "Bug"]);

        let empty: InfoData = serde_json::from_str(
            r#"{"repository":{"owner":{"login":"you"},"name":"new","url":"u",
                "viewerPermission":"ADMIN","defaultBranchRef":null,"parent":null,
                "pullRequestTemplates":null}}"#,
        )
        .expect("json");
        let info = info_of("github.com", empty).expect("info");
        assert!(info.can_push && info.default_branch.is_none() && info.templates.is_empty());
        let missing: InfoData = serde_json::from_str(r#"{"repository":null}"#).expect("json");
        assert_eq!(
            info_of("github.com", missing).err().map(|e| e.code),
            Some(ErrorCode::NotFound)
        );
    }

    /// A `gh` that writes its arguments and input to files next to it and prints `answer`.
    #[cfg(unix)]
    fn fake_gh(dir: &std::path::Path, answer: &str) -> Gh {
        use std::os::unix::fs::PermissionsExt as _;
        let path = dir.join("gh");
        let script = format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > '{0}/args'\ncat > '{0}/input'\nprintf '%s' '{answer}'\n",
            dir.display()
        );
        std::fs::write(&path, script).expect("script");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("mode");
        super::super::gh_at(&path)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn creates_and_finds_pull_requests() {
        let dir = tempfile::tempdir().expect("temp dir");
        let repo = GitHubRepo {
            host: "github.com".into(),
            owner: "you".into(),
            name: "site".into(),
        };
        let answer = r#"{"number":13,"title":"Add a dark mode","html_url":"https://github.com/you/site/pull/13","draft":true}"#;
        let gh = fake_gh(dir.path(), answer);
        let made = create_pull(&gh, &repo, &new(Some("ana")))
            .await
            .expect("created");
        assert_eq!(made.number, 13);
        assert_eq!(made.url, "https://github.com/you/site/pull/13");
        let args = std::fs::read_to_string(dir.path().join("args")).expect("args");
        assert!(args.contains("POST\n") && args.contains("repos/you/site/pulls\n"));
        let input: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.path().join("input")).expect("input"))
                .expect("json");
        assert_eq!(input["head"], "ana:feature/dark-mode");

        let gh = fake_gh(dir.path(), &format!("[{answer}]"));
        let found = open_pull_of(&gh, &repo, "you", "feature/dark-mode")
            .await
            .expect("found");
        assert_eq!(found.map(|p| p.number), Some(13));
        let args = std::fs::read_to_string(dir.path().join("args")).expect("args");
        assert!(args.contains("pulls?state=open&per_page=1&head=you%3Afeature%2Fdark-mode\n"));
        let gh = fake_gh(dir.path(), "[]");
        let none = open_pull_of(&gh, &repo, "you", "x").await.expect("none");
        assert!(none.is_none());
    }
}
