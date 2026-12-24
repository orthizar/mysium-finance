# Decides whether the release PR may be merged without a human. Input: the facts auto-merge.sh
# gathered. Output: {merge, reasons, stuck, final, releasable}; `stuck` means the run must fail so
# that someone looks; `final` that waiting for release-please or CI cannot lift a refusal
# (wait-merge.sh then stops); `releasable` that something since the published release belongs in one. Every rule states what must be TRUE, so a missing or
# malformed fact is a reason not to merge. Text from the PR and the commits is only ever data here.

def version: capture("^v?(?<a>[0-9]+)\\.(?<b>[0-9]+)\\.(?<c>[0-9]+)$") | [.a, .b, .c] | map(tonumber);

def breaking:
  test("(^|\n)[ \t*-]*[A-Za-z]+(\\([^)\n]*\\))?!:")
  or test("(^|\n)[ \t*-]*BREAKING[ -]CHANGES?[ \t]*:");

# A commit that belongs in a changelog, so the release PR has to list it before it is merged.
def releasable:
  breaking
  or test("(^|\n)[ \t*-]*(feat|fix|perf|revert|deps|security)(\\([^)\n]*\\))?:"; "i")
  or test("(^|\n)[ \t]*Release-As:"; "i");

def release_as: test("(^|\n)[ \t*-]*Release-As[ \t]*:"; "i");

def subject: split("\n")[0] // "";

# The same types pr-checks accepts in a PR title.
def conventional:
  subject | test("^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert|deps|security)(\\([^)]*\\))?!?: .");

# A commit list is usable only when it is complete (the compare API can truncate).
def complete:
  (.total | type) == "number" and (.messages | type) == "array"
  and (.messages | length) == .total and all(.messages[]; type == "string");

# Passes only on exactly one `true`; false, null, no output and errors are all refusals.
def rule(ok; reason): if ((try [ok] catch []) == [true]) then empty else {reason: reason, final: false} end;
# The same, for a refusal that stays however long the run waits.
def veto(ok; reason): rule(ok; reason) | .final = true;

. as $f
| (.app_login // "") as $app
| ((try ($f.pr.title | capture("^chore: release (?<v>[0-9]+\\.[0-9]+\\.[0-9]+)$").v) catch null) // null) as $v
| [
    veto($app | test("^[A-Za-z0-9-]+\\[bot\\]$"); "the release app is unknown"),
    veto($f.pr.state == "open" and $f.pr.draft == false; "the PR is not open, or is a draft"),
    veto($f.pr.base_ref == "main"; "the PR does not target main"),
    veto($f.pr.head_ref == "release-please--branches--main--components--mysium-finance"; "not the release branch"),
    veto(($f.repo | length) > 0 and $f.pr.head_repo == $f.repo; "the PR comes from another repository"),
    veto($f.pr.user_login == $app and $f.pr.user_type == "Bot"; "the PR was not opened by the release app"),
    veto(($f.commit_authors | length) > 0 and all($f.commit_authors[]; . == $app);
         "the branch has commits that are not the release app's"),
    veto(($f.files | length) > 0 and all($f.files[];
           IN(".release-please-manifest.json", "CHANGELOG.md", "compose.yaml",
              "packages/core/package.json", "packages/server/package.json", "packages/web/package.json"));
         "the PR changes files a release does not change"),
    veto(($f.pr.labels | type) == "array" and all($f.pr.labels[]; ascii_downcase != "hold"); "label hold"),
    rule($f.pr.labels | index("autorelease: pending") != null; "label 'autorelease: pending' is missing"),
    rule($v != null; "the title is not 'chore: release X.Y.Z'"),
    rule(($v | version) > ($f.released_tag | version); "the version is not newer than the published release"),
    veto(($v | version)[0] == ($f.released_tag | version)[0]; "major version bump"),
    rule($f.pr.body | contains("## [" + $v + "]"); "the PR body has no changelog for this version"),
    veto($f.pr.body | test("#+[^\n]*BREAKING CHANGES"; "i") | not; "the changelog lists breaking changes"),
    # Since the last PUBLISHED release, so a breaking release that failed to publish still counts.
    rule($f.since_release | complete; "the commits since the published release could not be listed"),
    veto(all($f.since_release.messages[]; breaking | not); "a commit since the published release is breaking"),
    veto(all($f.since_release.messages[]; release_as | not);
         "a commit since the published release forces the version (Release-As)"),
    # release-please and the breaking rule above can only judge commits that say what they are.
    veto(all($f.since_release.messages[]; conventional);
         "a commit since the published release has no Conventional Commit subject"),
    rule($f.unlisted | complete; "the commits newer than the PR could not be listed"),
    rule(all($f.unlisted.messages[]; releasable | not); "main has changes the release PR does not list yet"),
    # The ruleset enforces these too; checked here so that loosening it does not ship untested code.
    (("test, typecheck, build", "pr-checks") as $name
     | [$f.checks[]? | select(.name == $name and .app_id == 15368)] as $runs
     | rule(($runs | length) > 0 and all($runs[]; .status == "completed" and .conclusion == "success");
            "check '\($name)' has not passed")),
    rule($f.pr.mergeable_state == "clean"; "GitHub does not report the PR as clean (\($f.pr.mergeable_state))")
  ]
| . as $refusals
# A failed check is final only once the PR lists all of main: until then release-please may still
# replace the branch, and with it the checks.
| (($f.unlisted | complete) and all($f.unlisted.messages[]; releasable | not)
   and any($f.checks[]?; (.name == "test, typecheck, build" or .name == "pr-checks") and .app_id == 15368
           and .status == "completed" and .conclusion != "success")) as $failed
# Only a commit body looks releasable: release-please may never list it, so the PR would wait for ever.
| {merge: ($refusals | length == 0), reasons: [$refusals[].reason],
   stuck: ([$f.unlisted.messages[]? | strings | select(releasable and (subject | releasable | not))] | length > 0),
   final: (any($refusals[]; .final) or ($failed // false)),
   releasable: (try (($f.since_release | complete) and all($f.since_release.messages[]; releasable | not) | not) catch true)}
