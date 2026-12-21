// SPDX-License-Identifier: GPL-3.0-or-later
//! Pull requests: listing them, reading one (its conversation, commits and checks), its changed
//! files and the files' contents. Reads go through GraphQL, where one query answers what would
//! take a call per part over REST; the changed files and contents come from REST, which has the
//! paths files were renamed from and the raw contents.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::{RAW, check_host, check_name, encode_repo_path, gh};
use crate::error::{CmdError, CmdResult, ErrorCode};

/// A repository on GitHub.
#[derive(Debug, Clone, Deserialize, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepo {
    pub host: String,
    pub owner: String,
    pub name: String,
}

impl GitHubRepo {
    /// The host and the names, checked before they go into a query or a path.
    pub(crate) fn checked(&self) -> CmdResult<(&str, &str, &str)> {
        Ok((
            check_host(&self.host)?,
            check_name(&self.owner)?,
            check_name(&self.name)?,
        ))
    }
}

/// Which pull requests a list shows.
#[derive(Debug, Clone, Copy, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PullFilter {
    Open,
    /// Open, opened by the user.
    Mine,
    /// Open, waiting for the user's review.
    Review,
    /// Closed or merged.
    Closed,
}

#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PullState {
    Open,
    Closed,
    Merged,
}

/// What the reviews decided, as branch protection sees it.
#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReviewDecision {
    Approved,
    ChangesRequested,
    ReviewRequired,
}

/// How a check (or all of a commit's checks together) went.
#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CheckState {
    Success,
    Failure,
    Pending,
    Neutral,
    Skipped,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullLabel {
    pub name: String,
    /// Hex colour without `#` (`d73a4a`).
    pub color: String,
}

/// A pull request as lists show it.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullSummary {
    pub number: u32,
    pub title: String,
    pub url: String,
    pub state: PullState,
    pub draft: bool,
    /// `None` for a deleted account.
    pub author: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// The branch with the changes, and the repository it is in (`None` once deleted).
    pub head_ref: String,
    pub head_owner: Option<String>,
    pub head_repo: Option<String>,
    /// The changes come from another repository (a fork).
    pub cross_repository: bool,
    /// The branch the changes go into.
    pub base_ref: String,
    pub comments: u32,
    pub review: Option<ReviewDecision>,
    /// The checks of the newest commit, all together.
    pub checks: Option<CheckState>,
    pub labels: Vec<PullLabel>,
}

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullList {
    /// How many match, of which `pulls` are the most recently updated.
    pub total: u32,
    pub pulls: Vec<PullSummary>,
}

#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Mergeability {
    Mergeable,
    Conflicting,
    /// GitHub has not worked it out yet.
    Unknown,
}

/// Whether the pull request can be merged now, and if not, why.
#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MergeState {
    /// The base branch moved on and must be merged in first.
    Behind,
    /// Required reviews or checks are missing.
    Blocked,
    Clean,
    /// Conflicts.
    Dirty,
    Draft,
    HasHooks,
    /// Checks failed that are not required.
    Unstable,
    Unknown,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MergeMethod {
    Merge,
    Squash,
    Rebase,
}

#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReviewState {
    Approved,
    ChangesRequested,
    Commented,
    Dismissed,
    Pending,
}

/// Someone asked to review, or who reviewed (their latest review).
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullReviewer {
    /// A user's login, or a team's `org/slug`.
    pub login: String,
    pub team: bool,
    /// `None` while the review is only requested.
    pub state: Option<ReviewState>,
}

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullCommit {
    pub oid: String,
    pub headline: String,
    /// The author's login, else their name.
    pub author: Option<String>,
    pub date: String,
    pub checks: Option<CheckState>,
}

#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PullEventKind {
    Comment,
    Review,
}

/// A comment or a review in the conversation.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullEvent {
    pub kind: PullEventKind,
    pub id: String,
    pub author: Option<String>,
    /// Markdown.
    pub body: String,
    pub at: String,
    pub url: String,
    /// Reviews: what was decided, and how many comments on lines of code came with it.
    pub state: Option<ReviewState>,
    pub code_comments: u32,
}

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullCheck {
    pub name: String,
    /// The workflow of a GitHub Actions job.
    pub workflow: Option<String>,
    pub state: CheckState,
    pub url: Option<String>,
    pub description: Option<String>,
}

/// A pull request with its conversation, commits and checks.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullDetail {
    pub pull: PullSummary,
    /// Its GraphQL id (marking it ready for review, or a draft again).
    pub node_id: String,
    /// Markdown.
    pub body: String,
    pub additions: u32,
    pub deletions: u32,
    pub changed_files: u32,
    pub head_oid: String,
    pub base_oid: String,
    pub mergeable: Mergeability,
    pub merge_state: MergeState,
    pub merged_at: Option<String>,
    pub merged_by: Option<String>,
    pub closed_at: Option<String>,
    /// The author lets maintainers push to the branch of their fork.
    pub maintainer_can_modify: bool,
    /// Its branch still exists (it is deleted after merging, often).
    pub head_ref_exists: bool,
    /// The user may edit the pull request (title, description, state).
    pub viewer_can_update: bool,
    pub viewer_did_author: bool,
    /// The user may push to (and merge into) the repository.
    pub viewer_can_push: bool,
    /// The ways the repository allows merging.
    pub merge_methods: Vec<MergeMethod>,
    pub reviewers: Vec<PullReviewer>,
    /// The newest commits (up to 100), oldest first, of `commit_count`.
    pub commits: Vec<PullCommit>,
    pub commit_count: u32,
    /// The newest comments and reviews, oldest first; `hidden_events` older ones are not
    /// included.
    pub events: Vec<PullEvent>,
    pub hidden_events: u32,
    pub checks: Vec<PullCheck>,
}

// --- GraphQL ------------------------------------------------------------------------------------

const PULL_FIELDS: &str = r"
fragment Pull on PullRequest {
  number title url state isDraft createdAt updatedAt
  author { login }
  headRefName baseRefName isCrossRepository
  headRepositoryOwner { login }
  headRepository { name }
  comments { totalCount }
  reviewDecision
  labels(first: 20) { nodes { name color } }
  lastCommit: commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}";

const LIST_QUERY: &str = r"
query($q: String!, $n: Int!) {
  search(query: $q, type: ISSUE, first: $n) {
    issueCount
    nodes { __typename ...Pull }
  }
}";

const DETAIL_QUERY: &str = r"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    viewerPermission
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
    pullRequest(number: $number) {
      ...Pull
      body additions deletions changedFiles
      id headRefOid baseRefOid headRef { id }
      mergeable mergeStateStatus
      mergedAt mergedBy { login } closedAt
      maintainerCanModify viewerCanUpdate viewerDidAuthor
      reviewRequests(first: 50) {
        nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug organization { login } } } }
      }
      latestReviews(first: 50) { nodes { author { login } state } }
      commitList: commits(last: 100) {
        totalCount
        nodes { commit { oid messageHeadline committedDate author { name user { login } } statusCheckRollup { state } } }
      }
      conversation: comments(last: 100) { totalCount nodes { id author { login } body createdAt url } }
      reviews(last: 100) {
        totalCount
        nodes { id author { login } state body submittedAt url comments { totalCount } }
      }
      checks: commits(last: 1) {
        nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
          __typename
          ... on CheckRun { name status conclusion detailsUrl checkSuite { workflowRun { workflow { name } } } }
          ... on StatusContext { context state targetUrl description }
        } } } } }
      }
    }
  }
}";

#[derive(Deserialize)]
struct Count {
    #[serde(rename = "totalCount")]
    total: u32,
}

#[derive(Deserialize)]
struct Login {
    login: String,
}

#[derive(Deserialize)]
struct Name {
    name: String,
}

#[derive(Deserialize)]
struct Nodes<T> {
    #[serde(default = "Vec::new")]
    nodes: Vec<Option<T>>,
}

impl<T> Nodes<T> {
    fn into_iter(self) -> impl Iterator<Item = T> {
        self.nodes.into_iter().flatten()
    }
}

#[derive(Deserialize)]
struct CountedNodes<T> {
    #[serde(rename = "totalCount")]
    total: u32,
    #[serde(default = "Vec::new")]
    nodes: Vec<Option<T>>,
}

#[derive(Deserialize)]
struct Rollup {
    state: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RollupCommit {
    status_check_rollup: Option<Rollup>,
}

#[derive(Deserialize)]
struct CommitOf<T> {
    commit: T,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPull {
    number: u32,
    title: String,
    url: String,
    state: String,
    is_draft: bool,
    created_at: String,
    updated_at: String,
    author: Option<Login>,
    head_ref_name: String,
    base_ref_name: String,
    is_cross_repository: bool,
    head_repository_owner: Option<Login>,
    head_repository: Option<Name>,
    comments: Count,
    review_decision: Option<String>,
    labels: Option<Nodes<PullLabel>>,
    last_commit: Nodes<CommitOf<RollupCommit>>,
}

impl<'de> Deserialize<'de> for PullLabel {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct L {
            name: String,
            #[serde(default)]
            color: String,
        }
        let l = L::deserialize(d)?;
        Ok(Self {
            name: l.name,
            color: l.color,
        })
    }
}

/// The overall state of a commit's checks (`StatusState`).
fn rollup_state(s: &str) -> Option<CheckState> {
    match s {
        "SUCCESS" => Some(CheckState::Success),
        "FAILURE" | "ERROR" => Some(CheckState::Failure),
        "PENDING" | "EXPECTED" => Some(CheckState::Pending),
        _ => None,
    }
}

impl RawPull {
    fn summary(self) -> PullSummary {
        let checks = self
            .last_commit
            .into_iter()
            .next()
            .and_then(|c| c.commit.status_check_rollup)
            .and_then(|r| rollup_state(&r.state));
        PullSummary {
            number: self.number,
            title: self.title,
            url: self.url,
            state: match self.state.as_str() {
                "MERGED" => PullState::Merged,
                "CLOSED" => PullState::Closed,
                _ => PullState::Open,
            },
            draft: self.is_draft,
            author: self.author.map(|a| a.login),
            created_at: self.created_at,
            updated_at: self.updated_at,
            head_ref: self.head_ref_name,
            head_owner: self.head_repository_owner.map(|o| o.login),
            head_repo: self.head_repository.map(|r| r.name),
            cross_repository: self.is_cross_repository,
            base_ref: self.base_ref_name,
            comments: self.comments.total,
            review: match self.review_decision.as_deref() {
                Some("APPROVED") => Some(ReviewDecision::Approved),
                Some("CHANGES_REQUESTED") => Some(ReviewDecision::ChangesRequested),
                Some("REVIEW_REQUIRED") => Some(ReviewDecision::ReviewRequired),
                _ => None,
            },
            checks,
            labels: self
                .labels
                .map(|l| l.into_iter().collect())
                .unwrap_or_default(),
        }
    }
}

/// A search result: pull requests, or (never, given the query) issues.
#[derive(Deserialize)]
#[serde(tag = "__typename")]
enum SearchNode {
    PullRequest(Box<RawPull>),
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Search {
    issue_count: u32,
    nodes: Vec<Option<SearchNode>>,
}

#[derive(Deserialize)]
struct SearchData {
    search: Search,
}

/// The search query of a list: the repository's pull requests, newest activity first.
fn search_query(owner: &str, name: &str, filter: PullFilter, text: &str) -> String {
    let filter = match filter {
        PullFilter::Open => "is:open",
        PullFilter::Mine => "is:open author:@me",
        PullFilter::Review => "is:open review-requested:@me",
        PullFilter::Closed => "is:closed",
    };
    let text: String = text.trim().chars().take(256).collect();
    let mut q = format!("repo:{owner}/{name} is:pr {filter} sort:updated-desc");
    if !text.is_empty() {
        q.push(' ');
        q.push_str(&text);
    }
    q
}

/// How many pull requests a list holds at most.
const LIST_SIZE: u32 = 50;

/// The pull requests of `repo` that `filter` and the search `text` select, most recently
/// updated first.
#[tauri::command]
#[specta::specta]
pub async fn github_pulls(
    repo: GitHubRepo,
    filter: PullFilter,
    text: String,
) -> CmdResult<PullList> {
    let (host, owner, name) = repo.checked()?;
    let query = format!("{LIST_QUERY}\n{PULL_FIELDS}");
    let data: SearchData = gh()
        .await?
        .graphql(
            host,
            &query,
            serde_json::json!({
                "q": search_query(owner, name, filter, &text),
                "n": LIST_SIZE,
            }),
        )
        .await?;
    Ok(list_of(data))
}

fn list_of(data: SearchData) -> PullList {
    PullList {
        total: data.search.issue_count,
        pulls: data
            .search
            .nodes
            .into_iter()
            .flatten()
            .filter_map(|n| match n {
                SearchNode::PullRequest(p) => Some(p.summary()),
                SearchNode::Other => None,
            })
            .collect(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawDetail {
    #[serde(flatten)]
    pull: RawPull,
    id: String,
    #[serde(default)]
    body: String,
    additions: u32,
    deletions: u32,
    changed_files: u32,
    head_ref_oid: String,
    base_ref_oid: String,
    mergeable: String,
    merge_state_status: Option<String>,
    merged_at: Option<String>,
    merged_by: Option<Login>,
    closed_at: Option<String>,
    maintainer_can_modify: bool,
    /// Asked for only to see whether it exists.
    head_ref: Option<serde::de::IgnoredAny>,
    viewer_can_update: bool,
    viewer_did_author: bool,
    review_requests: Option<Nodes<ReviewRequest>>,
    latest_reviews: Option<Nodes<LatestReview>>,
    commit_list: CountedNodes<CommitOf<RawCommit>>,
    conversation: CountedNodes<RawComment>,
    reviews: CountedNodes<RawReview>,
    checks: Nodes<CommitOf<ChecksCommit>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewRequest {
    requested_reviewer: Option<Reviewer>,
}

#[derive(Deserialize)]
#[serde(tag = "__typename")]
enum Reviewer {
    User {
        login: String,
    },
    Team {
        slug: String,
        organization: Option<Login>,
    },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct LatestReview {
    author: Option<Login>,
    state: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCommit {
    oid: String,
    message_headline: String,
    committed_date: String,
    author: Option<GitActor>,
    status_check_rollup: Option<Rollup>,
}

#[derive(Deserialize)]
struct GitActor {
    name: Option<String>,
    user: Option<Login>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawComment {
    id: String,
    author: Option<Login>,
    #[serde(default)]
    body: String,
    created_at: String,
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawReview {
    id: String,
    author: Option<Login>,
    state: String,
    #[serde(default)]
    body: String,
    submitted_at: Option<String>,
    url: String,
    comments: Count,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChecksCommit {
    status_check_rollup: Option<Contexts>,
}

#[derive(Deserialize)]
struct Contexts {
    contexts: Nodes<CheckContext>,
}

#[derive(Deserialize)]
#[serde(tag = "__typename")]
enum CheckContext {
    #[serde(rename_all = "camelCase")]
    CheckRun {
        name: String,
        status: String,
        conclusion: Option<String>,
        details_url: Option<String>,
        check_suite: Option<CheckSuite>,
    },
    #[serde(rename_all = "camelCase")]
    StatusContext {
        context: String,
        state: String,
        target_url: Option<String>,
        description: Option<String>,
    },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckSuite {
    workflow_run: Option<WorkflowRun>,
}

#[derive(Deserialize)]
struct WorkflowRun {
    workflow: Name,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRepository {
    viewer_permission: Option<String>,
    merge_commit_allowed: bool,
    squash_merge_allowed: bool,
    rebase_merge_allowed: bool,
    pull_request: Option<RawDetail>,
}

#[derive(Deserialize)]
struct DetailData {
    repository: Option<RawRepository>,
}

fn review_state(s: &str) -> Option<ReviewState> {
    match s {
        "APPROVED" => Some(ReviewState::Approved),
        "CHANGES_REQUESTED" => Some(ReviewState::ChangesRequested),
        "COMMENTED" => Some(ReviewState::Commented),
        "DISMISSED" => Some(ReviewState::Dismissed),
        "PENDING" => Some(ReviewState::Pending),
        _ => None,
    }
}

/// How one check went: a check run (`status`, then `conclusion`) or a commit status (`state`).
fn check_of(c: CheckContext) -> Option<PullCheck> {
    match c {
        CheckContext::CheckRun {
            name,
            status,
            conclusion,
            details_url,
            check_suite,
        } => {
            let state = if status == "COMPLETED" {
                match conclusion.as_deref() {
                    Some("SUCCESS") => CheckState::Success,
                    Some("NEUTRAL") => CheckState::Neutral,
                    Some("SKIPPED") => CheckState::Skipped,
                    Some("CANCELLED") => CheckState::Cancelled,
                    _ => CheckState::Failure,
                }
            } else {
                CheckState::Pending
            };
            Some(PullCheck {
                name,
                workflow: check_suite
                    .and_then(|s| s.workflow_run)
                    .map(|r| r.workflow.name),
                state,
                url: details_url,
                description: None,
            })
        }
        CheckContext::StatusContext {
            context,
            state,
            target_url,
            description,
        } => Some(PullCheck {
            name: context,
            workflow: None,
            state: rollup_state(&state).unwrap_or(CheckState::Neutral),
            url: target_url,
            description,
        }),
        CheckContext::Other => None,
    }
}

/// Failed checks first, then the running ones, then the rest; by name within each.
fn check_order(c: &PullCheck) -> (u8, String, String) {
    let rank = match c.state {
        CheckState::Failure => 0,
        CheckState::Pending => 1,
        CheckState::Cancelled => 2,
        CheckState::Success => 3,
        CheckState::Neutral => 4,
        CheckState::Skipped => 5,
    };
    (
        rank,
        c.workflow.clone().unwrap_or_default(),
        c.name.to_lowercase(),
    )
}

fn detail_of(data: DetailData, number: u32) -> CmdResult<PullDetail> {
    let not_found = || {
        CmdError::new(
            ErrorCode::NotFound,
            format!("Pull request #{number} was not found"),
        )
    };
    let repo = data.repository.ok_or_else(not_found)?;
    let d = repo.pull_request.ok_or_else(not_found)?;

    // Reviewers: those asked, then those who reviewed (their latest review).
    let mut reviewers: Vec<PullReviewer> = Vec::new();
    for r in d.latest_reviews.map(Nodes::into_iter).into_iter().flatten() {
        let (Some(author), Some(state)) = (r.author, review_state(&r.state)) else {
            continue;
        };
        if state != ReviewState::Pending {
            reviewers.push(PullReviewer {
                login: author.login,
                team: false,
                state: Some(state),
            });
        }
    }
    for r in d
        .review_requests
        .map(Nodes::into_iter)
        .into_iter()
        .flatten()
    {
        let (login, team) = match r.requested_reviewer {
            Some(Reviewer::User { login }) => (login, false),
            Some(Reviewer::Team { slug, organization }) => (
                match organization {
                    Some(o) => format!("{}/{slug}", o.login),
                    None => slug,
                },
                true,
            ),
            _ => continue,
        };
        // Asked again after reviewing: the request is what matters now.
        reviewers.retain(|x| x.login != login);
        reviewers.push(PullReviewer {
            login,
            team,
            state: None,
        });
    }

    let commit_count = d.commit_list.total;
    let commits = d
        .commit_list
        .nodes
        .into_iter()
        .flatten()
        .map(|c| {
            let c = c.commit;
            PullCommit {
                oid: c.oid,
                headline: c.message_headline,
                author: c
                    .author
                    .and_then(|a| a.user.map(|u| u.login).or(a.name))
                    .filter(|a| !a.is_empty()),
                date: c.committed_date,
                checks: c.status_check_rollup.and_then(|r| rollup_state(&r.state)),
            }
        })
        .collect();

    // The conversation: comments and submitted reviews, in time order. A review that only
    // commented on lines of code still shows, as "reviewed".
    let mut events: Vec<PullEvent> = Vec::new();
    let hidden_comments = d
        .conversation
        .total
        .saturating_sub(u32::try_from(d.conversation.nodes.len()).unwrap_or(u32::MAX));
    let hidden_reviews = d
        .reviews
        .total
        .saturating_sub(u32::try_from(d.reviews.nodes.len()).unwrap_or(u32::MAX));
    for c in d.conversation.nodes.into_iter().flatten() {
        events.push(PullEvent {
            kind: PullEventKind::Comment,
            id: c.id,
            author: c.author.map(|a| a.login),
            body: c.body,
            at: c.created_at,
            url: c.url,
            state: None,
            code_comments: 0,
        });
    }
    for r in d.reviews.nodes.into_iter().flatten() {
        let state = review_state(&r.state);
        let Some(at) = r.submitted_at else { continue };
        if state == Some(ReviewState::Pending) {
            continue;
        }
        events.push(PullEvent {
            kind: PullEventKind::Review,
            id: r.id,
            author: r.author.map(|a| a.login),
            body: r.body,
            at,
            url: r.url,
            state,
            code_comments: r.comments.total,
        });
    }
    // ISO 8601 times in UTC (`2026-03-01T10:00:00Z`) sort as text.
    events.sort_by(|a, b| a.at.cmp(&b.at));

    let mut checks: Vec<PullCheck> = d
        .checks
        .into_iter()
        .next()
        .and_then(|c| c.commit.status_check_rollup)
        .map(|r| r.contexts.into_iter().filter_map(check_of).collect())
        .unwrap_or_default();
    checks.sort_by_cached_key(check_order);

    let mut merge_methods = Vec::new();
    if repo.merge_commit_allowed {
        merge_methods.push(MergeMethod::Merge);
    }
    if repo.squash_merge_allowed {
        merge_methods.push(MergeMethod::Squash);
    }
    if repo.rebase_merge_allowed {
        merge_methods.push(MergeMethod::Rebase);
    }

    Ok(PullDetail {
        pull: d.pull.summary(),
        node_id: d.id,
        body: d.body,
        additions: d.additions,
        deletions: d.deletions,
        changed_files: d.changed_files,
        head_oid: d.head_ref_oid,
        base_oid: d.base_ref_oid,
        mergeable: match d.mergeable.as_str() {
            "MERGEABLE" => Mergeability::Mergeable,
            "CONFLICTING" => Mergeability::Conflicting,
            _ => Mergeability::Unknown,
        },
        merge_state: match d.merge_state_status.as_deref() {
            Some("BEHIND") => MergeState::Behind,
            Some("BLOCKED") => MergeState::Blocked,
            Some("CLEAN") => MergeState::Clean,
            Some("DIRTY") => MergeState::Dirty,
            Some("DRAFT") => MergeState::Draft,
            Some("HAS_HOOKS") => MergeState::HasHooks,
            Some("UNSTABLE") => MergeState::Unstable,
            _ => MergeState::Unknown,
        },
        merged_at: d.merged_at,
        merged_by: d.merged_by.map(|m| m.login),
        closed_at: d.closed_at,
        maintainer_can_modify: d.maintainer_can_modify,
        head_ref_exists: d.head_ref.is_some(),
        viewer_can_update: d.viewer_can_update,
        viewer_did_author: d.viewer_did_author,
        viewer_can_push: matches!(
            repo.viewer_permission.as_deref(),
            Some("WRITE" | "MAINTAIN" | "ADMIN")
        ),
        merge_methods,
        reviewers,
        commits,
        commit_count,
        events,
        hidden_events: hidden_comments + hidden_reviews,
        checks,
    })
}

/// Pull request `number` of `repo`, with its conversation, commits and checks.
#[tauri::command]
#[specta::specta]
pub async fn github_pull(repo: GitHubRepo, number: u32) -> CmdResult<PullDetail> {
    let (host, owner, name) = repo.checked()?;
    let query = format!("{DETAIL_QUERY}\n{PULL_FIELDS}");
    let data: DetailData = gh()
        .await?
        .graphql(
            host,
            &query,
            serde_json::json!({ "owner": owner, "name": name, "number": number }),
        )
        .await?;
    detail_of(data, number)
}

// --- Changed files ------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FileChange {
    Added,
    Modified,
    Deleted,
    Renamed,
    Copied,
    /// Only the mode changed (made executable…).
    Changed,
    Unchanged,
}

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullFile {
    pub path: String,
    /// Where a renamed or copied file came from.
    pub previous: Option<String>,
    pub change: FileChange,
    pub additions: u32,
    pub deletions: u32,
}

/// The files a pull request changes, from the commit its branch started from.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullFiles {
    /// Where the branch left the base branch (what GitHub compares with).
    pub merge_base: String,
    pub head: String,
    pub files: Vec<PullFile>,
    /// GitHub lists 3000 files at most.
    pub truncated: bool,
}

#[derive(Deserialize)]
struct RawFile {
    filename: String,
    previous_filename: Option<String>,
    status: String,
    #[serde(default)]
    additions: u32,
    #[serde(default)]
    deletions: u32,
}

impl RawFile {
    fn file(self) -> PullFile {
        PullFile {
            path: self.filename,
            previous: self.previous_filename,
            change: match self.status.as_str() {
                "added" => FileChange::Added,
                "removed" => FileChange::Deleted,
                "renamed" => FileChange::Renamed,
                "copied" => FileChange::Copied,
                "changed" => FileChange::Changed,
                "unchanged" => FileChange::Unchanged,
                _ => FileChange::Modified,
            },
            additions: self.additions,
            deletions: self.deletions,
        }
    }
}

#[derive(Deserialize)]
struct Compare {
    merge_base_commit: Sha,
}

#[derive(Deserialize)]
struct Sha {
    sha: String,
}

/// A full commit id (SHA-1 or SHA-256), lowercase hex.
fn check_oid(oid: &str) -> CmdResult<&str> {
    if (oid.len() == 40 || oid.len() == 64)
        && oid
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        Ok(oid)
    } else {
        Err(CmdError::invalid(format!("not a commit id: {oid}")))
    }
}

/// Files per page, and pages GitHub serves at most (3000 files).
const FILES_PER_PAGE: usize = 100;
const MAX_FILE_PAGES: usize = 30;

/// The files pull request `number` changes, as of commits `base` (the base branch) and
/// `head`.
#[tauri::command]
#[specta::specta]
pub async fn github_pull_files(
    repo: GitHubRepo,
    number: u32,
    base: String,
    head: String,
) -> CmdResult<PullFiles> {
    let (host, owner, name) = repo.checked()?;
    let (base, head) = (check_oid(&base)?, check_oid(&head)?);
    let gh = gh().await?;
    let compare = format!("repos/{owner}/{name}/compare/{base}...{head}?per_page=1");
    let compare = gh.api::<Compare>(host, "GET", &compare, None);
    let list = async {
        let mut files = Vec::new();
        for page in 1..=MAX_FILE_PAGES {
            let path = format!(
                "repos/{owner}/{name}/pulls/{number}/files?per_page={FILES_PER_PAGE}&page={page}"
            );
            let batch: Vec<RawFile> = gh.api(host, "GET", &path, None).await?;
            let last = batch.len() < FILES_PER_PAGE;
            files.extend(batch.into_iter().map(RawFile::file));
            if last {
                return Ok::<_, CmdError>((files, false));
            }
        }
        Ok((files, true))
    };
    let (compare, list) = tokio::join!(compare, list);
    let (files, truncated) = list?;
    Ok(PullFiles {
        merge_base: compare?.merge_base_commit.sha,
        head: head.to_owned(),
        files,
        truncated,
    })
}

/// A file as GitHub has it at a commit.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitHubFile {
    /// The text, unless the file is binary.
    pub text: Option<String>,
    pub size: u32,
}

/// Whether `bytes` are text: UTF-8 without NUL bytes (as git decides, in the first 8000).
fn text_of(bytes: Vec<u8>) -> Option<String> {
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// File `path` of `repo` at commit `rev`, or `None` where it does not exist.
#[tauri::command]
#[specta::specta]
pub async fn github_file(
    repo: GitHubRepo,
    rev: String,
    path: String,
) -> CmdResult<Option<GitHubFile>> {
    let (host, owner, name) = repo.checked()?;
    let rev = check_oid(&rev)?;
    let encoded = encode_repo_path(&path)?;
    let url = format!("repos/{owner}/{name}/contents/{encoded}?ref={rev}");
    match gh().await?.api_raw(host, "GET", &url, RAW, None).await {
        Ok(bytes) => Ok(Some(GitHubFile {
            size: u32::try_from(bytes.len()).unwrap_or(u32::MAX),
            text: text_of(bytes),
        })),
        Err(e) if e.code == ErrorCode::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn numbers(list: &PullList) -> Vec<u32> {
        list.pulls.iter().map(|p| p.number).collect()
    }

    fn repo() -> GitHubRepo {
        GitHubRepo {
            host: "github.com".into(),
            owner: "you".into(),
            name: "site".into(),
        }
    }

    #[test]
    fn checks_the_repository() {
        assert!(repo().checked().is_ok());
        let mut bad = repo();
        bad.owner = "you/../x".into();
        assert!(bad.checked().is_err());
        let mut bad = repo();
        bad.host = "github.com/evil".into();
        assert!(bad.checked().is_err());
    }

    #[test]
    fn builds_the_search() {
        assert_eq!(
            search_query("you", "site", PullFilter::Open, "  "),
            "repo:you/site is:pr is:open sort:updated-desc"
        );
        assert_eq!(
            search_query("you", "site", PullFilter::Review, "dark mode"),
            "repo:you/site is:pr is:open review-requested:@me sort:updated-desc dark mode"
        );
        assert_eq!(
            search_query("you", "site", PullFilter::Mine, ""),
            "repo:you/site is:pr is:open author:@me sort:updated-desc"
        );
        assert_eq!(
            search_query("you", "site", PullFilter::Closed, ""),
            "repo:you/site is:pr is:closed sort:updated-desc"
        );
    }

    #[test]
    fn checks_commit_ids_and_paths() {
        assert!(check_oid(&"a".repeat(40)).is_ok());
        assert!(check_oid(&"0".repeat(64)).is_ok());
        for bad in [
            "",
            "main",
            "ABCDEF0123456789ABCDEF0123456789ABCDEF01",
            "a b",
        ] {
            assert!(check_oid(bad).is_err(), "{bad}");
        }
        assert_eq!(
            encode_repo_path("src/a b/ü#?.ts").expect("path"),
            "src/a%20b/%C3%BC%23%3F.ts"
        );
        for bad in ["", "/a", "a//b", "a/../b", "./a", "a/"] {
            assert!(encode_repo_path(bad).is_err(), "{bad}");
        }
    }

    fn pull_json(number: u32, state: &str, extra: &str) -> String {
        format!(
            r#"{{"__typename":"PullRequest","number":{number},"title":"Pull {number}",
            "url":"https://github.com/you/site/pull/{number}","state":"{state}","isDraft":false,
            "createdAt":"2026-03-01T10:00:00Z","updatedAt":"2026-03-02T10:00:00Z",
            "author":{{"login":"ana"}},"headRefName":"feature","baseRefName":"main",
            "isCrossRepository":false,"headRepositoryOwner":{{"login":"you"}},
            "headRepository":{{"name":"site"}},"comments":{{"totalCount":2}},
            "reviewDecision":"APPROVED","labels":{{"nodes":[{{"name":"bug","color":"d73a4a"}}]}},
            "lastCommit":{{"nodes":[{{"commit":{{"statusCheckRollup":{{"state":"FAILURE"}}}}}}]}}{extra}}}"#
        )
    }

    #[test]
    fn reads_a_list() {
        let json = format!(
            r#"{{"search":{{"issueCount":3,"nodes":[{},{{"__typename":"Issue"}},{},null]}}}}"#,
            pull_json(7, "OPEN", ""),
            pull_json(5, "MERGED", r#","isDraft":true"#).replace(r#""isDraft":false,"#, ""),
        );
        let list = list_of(serde_json::from_str(&json).expect("list"));
        assert_eq!(list.total, 3);
        assert_eq!(numbers(&list), vec![7, 5]);
        let p = &list.pulls[0];
        assert_eq!(p.state, PullState::Open);
        assert_eq!(p.review, Some(ReviewDecision::Approved));
        assert_eq!(p.checks, Some(CheckState::Failure));
        assert_eq!(
            p.labels,
            vec![PullLabel {
                name: "bug".into(),
                color: "d73a4a".into()
            }]
        );
        assert_eq!(
            (p.head_owner.as_deref(), p.head_repo.as_deref()),
            (Some("you"), Some("site"))
        );
        assert_eq!(list.pulls[1].state, PullState::Merged);
        assert!(list.pulls[1].draft);
    }

    #[test]
    fn reads_a_pull_request() {
        let extra = r#",
            "id":"PR_kwDOAB","body":"Fixes **it**","additions":10,"deletions":2,"changedFiles":3,
            "headRefOid":"1111111111111111111111111111111111111111",
            "baseRefOid":"2222222222222222222222222222222222222222",
            "mergeable":"CONFLICTING","mergeStateStatus":"DIRTY",
            "mergedAt":null,"mergedBy":null,"closedAt":null,
            "maintainerCanModify":true,"headRef":{"id":"REF_1"},"viewerCanUpdate":true,"viewerDidAuthor":false,
            "reviewRequests":{"nodes":[
                {"requestedReviewer":{"__typename":"User","login":"bo"}},
                {"requestedReviewer":{"__typename":"Team","slug":"web","organization":{"login":"acme"}}},
                {"requestedReviewer":{"__typename":"Mannequin"}}]},
            "latestReviews":{"nodes":[
                {"author":{"login":"cy"},"state":"APPROVED"},
                {"author":{"login":"bo"},"state":"CHANGES_REQUESTED"}]},
            "commitList":{"totalCount":120,"nodes":[{"commit":{"oid":"1111111111111111111111111111111111111111",
                "messageHeadline":"Add it","committedDate":"2026-03-01T09:00:00Z",
                "author":{"name":"Ana","user":null},"statusCheckRollup":{"state":"PENDING"}}}]},
            "conversation":{"totalCount":3,"nodes":[{"id":"c1","author":null,"body":"Looks good",
                "createdAt":"2026-03-01T12:00:00Z","url":"https://github.com/you/site/pull/7#c1"}]},
            "reviews":{"totalCount":3,"nodes":[
                {"id":"r1","author":{"login":"cy"},"state":"APPROVED","body":"",
                 "submittedAt":"2026-03-01T11:00:00Z","url":"u1","comments":{"totalCount":2}},
                {"id":"r2","author":{"login":"me"},"state":"PENDING","body":"draft",
                 "submittedAt":null,"url":"u2","comments":{"totalCount":0}},
                {"id":"r3","author":{"login":"bo"},"state":"CHANGES_REQUESTED","body":"Not yet",
                 "submittedAt":"2026-03-01T13:00:00Z","url":"u3","comments":{"totalCount":0}}]},
            "checks":{"nodes":[{"commit":{"statusCheckRollup":{"contexts":{"nodes":[
                {"__typename":"CheckRun","name":"test","status":"COMPLETED","conclusion":"SUCCESS",
                 "detailsUrl":"https://x/1","checkSuite":{"workflowRun":{"workflow":{"name":"CI"}}}},
                {"__typename":"CheckRun","name":"lint","status":"IN_PROGRESS","conclusion":null,
                 "detailsUrl":null,"checkSuite":null},
                {"__typename":"StatusContext","context":"deploy","state":"ERROR",
                 "targetUrl":"https://x/2","description":"Failed"}]}}}}]}"#;
        let json = format!(
            r#"{{"repository":{{"viewerPermission":"WRITE","mergeCommitAllowed":true,
            "squashMergeAllowed":true,"rebaseMergeAllowed":false,"pullRequest":{}}}}}"#,
            pull_json(7, "OPEN", extra).replace(r#""__typename":"PullRequest","#, "")
        );
        let d = detail_of(serde_json::from_str(&json).expect("detail"), 7).expect("detail");
        assert_eq!(d.pull.number, 7);
        assert_eq!(d.body, "Fixes **it**");
        assert_eq!(d.node_id, "PR_kwDOAB");
        assert!(d.head_ref_exists);
        assert_eq!(d.mergeable, Mergeability::Conflicting);
        assert_eq!(d.merge_state, MergeState::Dirty);
        assert!(d.viewer_can_push);
        assert_eq!(
            d.merge_methods,
            vec![MergeMethod::Merge, MergeMethod::Squash]
        );
        assert_eq!(
            d.reviewers
                .iter()
                .map(|r| (r.login.as_str(), r.team, r.state))
                .collect::<Vec<_>>(),
            vec![
                ("cy", false, Some(ReviewState::Approved)),
                ("bo", false, None),
                ("acme/web", true, None),
            ]
        );
        assert_eq!(d.commit_count, 120);
        assert_eq!(d.commits[0].author.as_deref(), Some("Ana"));
        assert_eq!(d.commits[0].checks, Some(CheckState::Pending));
        // Comments and reviews in time order, without the pending review.
        assert_eq!(
            d.events.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(),
            vec!["r1", "c1", "r3"]
        );
        assert_eq!(d.events[0].code_comments, 2);
        assert_eq!(d.hidden_events, 2);
        assert_eq!(
            d.checks
                .iter()
                .map(|c| (c.name.as_str(), c.state))
                .collect::<Vec<_>>(),
            vec![
                ("deploy", CheckState::Failure),
                ("lint", CheckState::Pending),
                ("test", CheckState::Success),
            ]
        );
        assert_eq!(d.checks[2].workflow.as_deref(), Some("CI"));

        let missing = r#"{"repository":{"viewerPermission":"READ","mergeCommitAllowed":true,
            "squashMergeAllowed":true,"rebaseMergeAllowed":true,"pullRequest":null}}"#;
        let e = detail_of(serde_json::from_str(missing).expect("json"), 9).expect_err("missing");
        assert_eq!(e.code, ErrorCode::NotFound);
    }

    #[test]
    fn reads_changed_files_and_text() {
        let files: Vec<RawFile> = serde_json::from_str(
            r#"[{"filename":"b.ts","previous_filename":"a.ts","status":"renamed","additions":1,"deletions":0},
                {"filename":"c.png","status":"removed"}]"#,
        )
        .expect("files");
        let files: Vec<PullFile> = files.into_iter().map(RawFile::file).collect();
        assert_eq!(files[0].previous.as_deref(), Some("a.ts"));
        assert_eq!(files[0].change, FileChange::Renamed);
        assert_eq!(files[1].change, FileChange::Deleted);
        assert_eq!(text_of(b"hi\n".to_vec()).as_deref(), Some("hi\n"));
        assert_eq!(text_of(vec![0x89, b'P', 0, 1]), None);
        assert_eq!(text_of(vec![0xff, 0xfe]), None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reads_graphql_errors() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("gh");
        std::fs::write(
            &path,
            "#!/bin/sh\ncat >/dev/null\nprintf '%s' '{\"data\":{\"repository\":null},\"errors\":[{\"type\":\"NOT_FOUND\",\"message\":\"Could not resolve to a Repository\"}]}'\nexit 1\n",
        )
        .expect("script");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("mode");
        let gh = super::super::gh_at(&path);
        let e = gh
            .graphql::<DetailData>("github.com", DETAIL_QUERY, serde_json::json!({}))
            .await
            .err()
            .expect("error");
        assert_eq!(e.code, ErrorCode::NotFound);
        assert_eq!(e.message, "Could not resolve to a Repository");
    }
}
