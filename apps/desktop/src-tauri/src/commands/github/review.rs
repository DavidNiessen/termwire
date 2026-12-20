// SPDX-License-Identifier: GPL-3.0-or-later
//! Acting on a pull request: commenting on it, reviewing it, asking people to review it,
//! merging it (and deleting its branch after), bringing its branch up to date with the base
//! branch, closing and reopening it, and marking it ready for review or a draft again.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::pulls::{GitHubRepo, MergeMethod};
use super::{Gh, check_name, encode_segment, gh};
use crate::commands::git::check_branch_name;
use crate::error::{CmdError, CmdResult, ErrorCode};

/// Longest comment, review or commit message GitHub takes.
const MAX_BODY: usize = 65_536;
/// Longest merge commit title.
const MAX_TITLE: usize = 256;

fn check_number(number: u32) -> CmdResult<u32> {
    if number == 0 {
        return Err(CmdError::invalid("not a pull request number"));
    }
    Ok(number)
}

fn check_body(body: &str) -> CmdResult<&str> {
    if body.chars().count() > MAX_BODY {
        return Err(CmdError::invalid("the text is too long"));
    }
    Ok(body)
}

/// A full commit id, lowercase hex.
fn check_oid(oid: &str) -> CmdResult<&str> {
    let hex = oid
        .bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if (oid.len() == 40 || oid.len() == 64) && hex {
        Ok(oid)
    } else {
        Err(CmdError::invalid(format!("not a commit id: {oid}")))
    }
}

// --- Comments and reviews -----------------------------------------------------------------------

async fn comment(gh: &Gh, repo: &GitHubRepo, number: u32, body: &str) -> CmdResult<()> {
    let (host, owner, name) = repo.checked()?;
    let number = check_number(number)?;
    let body = check_body(body)?;
    if body.trim().is_empty() {
        return Err(CmdError::invalid("the comment is empty"));
    }
    let path = format!("repos/{owner}/{name}/issues/{number}/comments");
    let _: serde_json::Value = gh
        .api(
            host,
            "POST",
            &path,
            Some(&serde_json::json!({ "body": body })),
        )
        .await?;
    Ok(())
}

/// Adds a comment to the conversation of pull request `number`.
#[tauri::command]
#[specta::specta]
pub async fn github_comment(repo: GitHubRepo, number: u32, body: String) -> CmdResult<()> {
    comment(&gh().await?, &repo, number, &body).await
}

/// What a review says.
#[derive(Debug, Clone, Copy, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReviewEvent {
    Approve,
    RequestChanges,
    Comment,
}

fn review_body(event: ReviewEvent, body: &str, commit: &str) -> CmdResult<serde_json::Value> {
    let body = check_body(body)?;
    let commit = check_oid(commit)?;
    // GitHub wants a text for these two; an approval may go without.
    if body.trim().is_empty() && event != ReviewEvent::Approve {
        return Err(CmdError::invalid("say what the review is about"));
    }
    let event = match event {
        ReviewEvent::Approve => "APPROVE",
        ReviewEvent::RequestChanges => "REQUEST_CHANGES",
        ReviewEvent::Comment => "COMMENT",
    };
    Ok(serde_json::json!({ "event": event, "body": body, "commit_id": commit }))
}

async fn review(
    gh: &Gh,
    repo: &GitHubRepo,
    number: u32,
    event: ReviewEvent,
    body: &str,
    commit: &str,
) -> CmdResult<()> {
    let (host, owner, name) = repo.checked()?;
    let number = check_number(number)?;
    let request = review_body(event, body, commit)?;
    let path = format!("repos/{owner}/{name}/pulls/{number}/reviews");
    let _: serde_json::Value = gh.api(host, "POST", &path, Some(&request)).await?;
    Ok(())
}

/// Reviews pull request `number` as of commit `commit` (its head as the user saw it).
#[tauri::command]
#[specta::specta]
pub async fn github_review(
    repo: GitHubRepo,
    number: u32,
    event: ReviewEvent,
    body: String,
    commit: String,
) -> CmdResult<()> {
    review(&gh().await?, &repo, number, event, &body, &commit).await
}

// --- Reviewers ----------------------------------------------------------------------------------

/// Someone who can be asked to review.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitHubUser {
    pub login: String,
    pub name: Option<String>,
}

const CANDIDATES_QUERY: &str = r"
query($owner: String!, $name: String!, $query: String) {
  repository(owner: $owner, name: $name) {
    assignableUsers(query: $query, first: 20) { nodes { login name } }
  }
}";

#[derive(Deserialize)]
struct CandidatesData {
    repository: Option<CandidatesRepo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CandidatesRepo {
    assignable_users: Users,
}

#[derive(Deserialize)]
struct Users {
    nodes: Vec<Option<RawUser>>,
}

#[derive(Deserialize)]
struct RawUser {
    login: String,
    name: Option<String>,
}

/// Up to 20 people who can review pull requests of `repo`, whose login or name contains `text`.
#[tauri::command]
#[specta::specta]
pub async fn github_reviewer_candidates(
    repo: GitHubRepo,
    text: String,
) -> CmdResult<Vec<GitHubUser>> {
    let (host, owner, name) = repo.checked()?;
    let text = text.trim();
    let query = (!text.is_empty()).then(|| text.chars().take(100).collect::<String>());
    let data: CandidatesData = gh()
        .await?
        .graphql(
            host,
            CANDIDATES_QUERY,
            serde_json::json!({ "owner": owner, "name": name, "query": query }),
        )
        .await?;
    let repo = data
        .repository
        .ok_or_else(|| CmdError::not_found("the repository is not on GitHub"))?;
    Ok(repo
        .assignable_users
        .nodes
        .into_iter()
        .flatten()
        .map(|u| GitHubUser {
            login: u.login,
            name: u.name.filter(|n| !n.is_empty()),
        })
        .collect())
}

fn logins(list: &[String]) -> CmdResult<Vec<&str>> {
    list.iter().map(|l| check_name(l)).collect()
}

async fn request_reviewers(
    gh: &Gh,
    repo: &GitHubRepo,
    number: u32,
    add: &[String],
    remove: &[String],
) -> CmdResult<()> {
    let (host, owner, name) = repo.checked()?;
    let number = check_number(number)?;
    let path = format!("repos/{owner}/{name}/pulls/{number}/requested_reviewers");
    let (add, remove) = (logins(add)?, logins(remove)?);
    if !remove.is_empty() {
        let body = serde_json::json!({ "reviewers": remove });
        gh.api_raw(host, "DELETE", &path, super::JSON, Some(&body))
            .await?;
    }
    if !add.is_empty() {
        let body = serde_json::json!({ "reviewers": add });
        let _: serde_json::Value = gh.api(host, "POST", &path, Some(&body)).await?;
    }
    Ok(())
}

/// Asks the people in `add` to review pull request `number`, and no longer those in `remove`.
#[tauri::command]
#[specta::specta]
pub async fn github_request_reviewers(
    repo: GitHubRepo,
    number: u32,
    add: Vec<String>,
    remove: Vec<String>,
) -> CmdResult<()> {
    request_reviewers(&gh().await?, &repo, number, &add, &remove).await
}

// --- Merging ------------------------------------------------------------------------------------

/// How to merge a pull request.
#[derive(Debug, Clone, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MergeRequest {
    pub method: MergeMethod,
    /// The head commit the user saw: GitHub refuses when the branch moved since.
    pub head: String,
    /// The commit's title and message; `None` for the repository's defaults.
    pub title: Option<String>,
    pub message: Option<String>,
}

fn merge_body(m: &MergeRequest) -> CmdResult<serde_json::Value> {
    let head = check_oid(&m.head)?;
    let method = match m.method {
        MergeMethod::Merge => "merge",
        MergeMethod::Squash => "squash",
        MergeMethod::Rebase => "rebase",
    };
    let mut body = serde_json::json!({ "merge_method": method, "sha": head });
    // A rebase makes no commit of its own: nothing to name.
    if m.method != MergeMethod::Rebase {
        if let Some(title) = m.title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
            if title.chars().count() > MAX_TITLE {
                return Err(CmdError::invalid("the commit title is too long"));
            }
            body["commit_title"] = serde_json::Value::from(title);
        }
        if let Some(message) = m.message.as_deref().filter(|t| !t.trim().is_empty()) {
            body["commit_message"] = serde_json::Value::from(check_body(message)?);
        }
    }
    Ok(body)
}

/// What merging made.
#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MergeOutcome {
    /// The commit now on the base branch.
    pub sha: String,
}

async fn merge(
    gh: &Gh,
    repo: &GitHubRepo,
    number: u32,
    m: &MergeRequest,
) -> CmdResult<MergeOutcome> {
    let (host, owner, name) = repo.checked()?;
    let number = check_number(number)?;
    let body = merge_body(m)?;
    let path = format!("repos/{owner}/{name}/pulls/{number}/merge");
    gh.api(host, "PUT", &path, Some(&body)).await.map_err(|e| {
        // The branch moved since it was shown (409): read it again before merging.
        if e.code == ErrorCode::Conflict {
            CmdError::new(
                ErrorCode::Conflict,
                "The pull request changed since it was shown: look at it again, then merge",
            )
        } else {
            e
        }
    })
}

/// Merges pull request `number` as `m` says.
#[tauri::command]
#[specta::specta]
pub async fn github_merge(
    repo: GitHubRepo,
    number: u32,
    m: MergeRequest,
) -> CmdResult<MergeOutcome> {
    merge(&gh().await?, &repo, number, &m).await
}

/// The path of branch `branch`'s ref: its parts encoded, its slashes kept.
fn branch_ref_path(branch: &str) -> CmdResult<String> {
    check_branch_name(branch)?;
    Ok(branch
        .split('/')
        .map(encode_segment)
        .collect::<Vec<_>>()
        .join("/"))
}

async fn delete_branch(gh: &Gh, repo: &GitHubRepo, branch: &str) -> CmdResult<()> {
    let (host, owner, name) = repo.checked()?;
    let path = format!(
        "repos/{owner}/{name}/git/refs/heads/{}",
        branch_ref_path(branch)?
    );
    match gh.api_raw(host, "DELETE", &path, super::JSON, None).await {
        Ok(_) => Ok(()),
        // Already gone (GitHub may delete merged branches by itself).
        Err(e)
            if e.code == ErrorCode::Invalid && e.message.contains("Reference does not exist") =>
        {
            Ok(())
        }
        Err(e) => Err(e),
    }
}

/// Deletes branch `branch` of `repo` on GitHub.
#[tauri::command]
#[specta::specta]
pub async fn github_delete_branch(repo: GitHubRepo, branch: String) -> CmdResult<()> {
    delete_branch(&gh().await?, &repo, &branch).await
}

/// Merges the base branch into the branch of pull request `number`, which must still be at
/// `head`.
#[tauri::command]
#[specta::specta]
pub async fn github_update_branch(repo: GitHubRepo, number: u32, head: String) -> CmdResult<()> {
    let (host, owner, name) = repo.checked()?;
    let number = check_number(number)?;
    let body = serde_json::json!({ "expected_head_sha": check_oid(&head)? });
    let path = format!("repos/{owner}/{name}/pulls/{number}/update-branch");
    let _: serde_json::Value = gh().await?.api(host, "PUT", &path, Some(&body)).await?;
    Ok(())
}

// --- State --------------------------------------------------------------------------------------

/// Closes pull request `number`, or reopens it with `open`.
#[tauri::command]
#[specta::specta]
pub async fn github_set_pull_open(repo: GitHubRepo, number: u32, open: bool) -> CmdResult<()> {
    let (host, owner, name) = repo.checked()?;
    let number = check_number(number)?;
    let body = serde_json::json!({ "state": if open { "open" } else { "closed" } });
    let path = format!("repos/{owner}/{name}/pulls/{number}");
    let _: serde_json::Value = gh().await?.api(host, "PATCH", &path, Some(&body)).await?;
    Ok(())
}

const READY_MUTATION: &str = r"
mutation($id: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } }
}";

const DRAFT_MUTATION: &str = r"
mutation($id: ID!) {
  convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } }
}";

/// A GraphQL node id (`PR_kwDO…`).
fn check_node_id(id: &str) -> CmdResult<&str> {
    let ok = !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'='));
    if ok {
        Ok(id)
    } else {
        Err(CmdError::invalid("not a pull request id"))
    }
}

/// Marks the pull request with GraphQL id `node` on `host` a draft, or ready for review.
#[tauri::command]
#[specta::specta]
pub async fn github_set_draft(host: String, node: String, draft: bool) -> CmdResult<()> {
    let host = super::check_host(&host)?;
    let id = check_node_id(&node)?;
    let mutation = if draft {
        DRAFT_MUTATION
    } else {
        READY_MUTATION
    };
    let _: serde_json::Value = gh()
        .await?
        .graphql(host, mutation, serde_json::json!({ "id": id }))
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const OID: &str = "0123456789abcdef0123456789abcdef01234567";

    #[cfg(unix)]
    fn repo() -> GitHubRepo {
        GitHubRepo {
            host: "github.com".into(),
            owner: "you".into(),
            name: "site".into(),
        }
    }

    #[test]
    fn builds_reviews() {
        assert_eq!(
            review_body(ReviewEvent::Approve, "", OID).expect("approve"),
            serde_json::json!({ "event": "APPROVE", "body": "", "commit_id": OID })
        );
        assert_eq!(
            review_body(ReviewEvent::RequestChanges, "Not yet", OID).expect("changes")["event"],
            "REQUEST_CHANGES"
        );
        // Without a text, only an approval; never for another commit id than a full one.
        assert!(review_body(ReviewEvent::Comment, "  ", OID).is_err());
        assert!(review_body(ReviewEvent::RequestChanges, "", OID).is_err());
        assert!(review_body(ReviewEvent::Approve, "", "abc").is_err());
    }

    #[test]
    fn builds_merges() {
        let m = |method, title: Option<&str>, message: Option<&str>| MergeRequest {
            method,
            head: OID.into(),
            title: title.map(str::to_owned),
            message: message.map(str::to_owned),
        };
        assert_eq!(
            merge_body(&m(MergeMethod::Squash, Some(" Add it (#7) "), Some("Body")))
                .expect("squash"),
            serde_json::json!({
                "merge_method": "squash",
                "sha": OID,
                "commit_title": "Add it (#7)",
                "commit_message": "Body",
            })
        );
        // Empty fields leave the repository's defaults; a rebase has no commit to name.
        assert_eq!(
            merge_body(&m(MergeMethod::Merge, Some(""), Some(" "))).expect("merge"),
            serde_json::json!({ "merge_method": "merge", "sha": OID })
        );
        assert_eq!(
            merge_body(&m(MergeMethod::Rebase, Some("x"), Some("y"))).expect("rebase"),
            serde_json::json!({ "merge_method": "rebase", "sha": OID })
        );
        let long = "x".repeat(MAX_TITLE + 1);
        assert!(merge_body(&m(MergeMethod::Merge, Some(&long), None)).is_err());
        let mut bad = m(MergeMethod::Merge, None, None);
        bad.head = "HEAD".into();
        assert!(merge_body(&bad).is_err());
    }

    #[test]
    fn checks_names_and_ids() {
        assert_eq!(
            branch_ref_path("feature/dark mode").ok(),
            None,
            "not a branch name"
        );
        assert_eq!(
            branch_ref_path("feature/über#1").expect("path"),
            "feature/%C3%BCber%231"
        );
        assert!(branch_ref_path("../x").is_err());
        assert!(check_node_id("PR_kwDOAB-x=").is_ok());
        assert!(check_node_id("PR x").is_err());
        assert!(check_node_id("").is_err());
        assert!(check_number(0).is_err());
        assert!(logins(&["ana".into(), "a b".into()]).is_err());
    }

    /// A `gh` that writes its arguments and input next to it and prints `answer`, exiting
    /// with `code` and `stderr`.
    #[cfg(unix)]
    fn fake_gh(dir: &std::path::Path, answer: &str, code: i32, stderr: &str) -> Gh {
        use std::os::unix::fs::PermissionsExt as _;
        let path = dir.join("gh");
        let script = format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" >> '{0}/args'\ncat >> '{0}/input'\nprintf '%s' '{answer}'\nprintf '%s' '{stderr}' >&2\nexit {code}\n",
            dir.display()
        );
        std::fs::write(&path, script).expect("script");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("mode");
        super::super::gh_at(&path)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn talks_to_github() {
        let dir = tempfile::tempdir().expect("temp dir");
        let args = || std::fs::read_to_string(dir.path().join("args")).unwrap_or_default();
        let reset = || {
            let _ = std::fs::remove_file(dir.path().join("args"));
            let _ = std::fs::remove_file(dir.path().join("input"));
        };

        let gh = fake_gh(dir.path(), "{}", 0, "");
        comment(&gh, &repo(), 7, "Thanks!").await.expect("comment");
        assert!(args().contains("repos/you/site/issues/7/comments\n"));
        assert!(comment(&gh, &repo(), 7, " ").await.is_err());

        reset();
        request_reviewers(&gh, &repo(), 7, &["ana".into()], &["bo".into()])
            .await
            .expect("reviewers");
        let said = args();
        let delete = said.find("DELETE").expect("delete");
        let post = said.find("POST").expect("post");
        assert!(delete < post, "removes first: {said}");

        reset();
        delete_branch(&gh, &repo(), "feature/x")
            .await
            .expect("delete");
        assert!(args().contains("repos/you/site/git/refs/heads/feature/x\n"));
        let gone = fake_gh(
            dir.path(),
            r#"{"message":"Reference does not exist"}"#,
            1,
            "gh: Reference does not exist (HTTP 422)",
        );
        delete_branch(&gone, &repo(), "feature/x")
            .await
            .expect("already gone");

        let moved = fake_gh(
            dir.path(),
            r#"{"message":"Head branch was modified. Review and try the merge again."}"#,
            1,
            "gh: Head branch was modified. (HTTP 409)",
        );
        let m = MergeRequest {
            method: MergeMethod::Squash,
            head: OID.into(),
            title: None,
            message: None,
        };
        let e = merge(&moved, &repo(), 7, &m).await.expect_err("refused");
        assert_eq!(e.code, ErrorCode::Conflict);
        let merged = fake_gh(
            dir.path(),
            &format!(r#"{{"sha":"{OID}","merged":true}}"#),
            0,
            "",
        );
        assert_eq!(
            merge(&merged, &repo(), 7, &m).await.expect("merged").sha,
            OID
        );
    }
}
