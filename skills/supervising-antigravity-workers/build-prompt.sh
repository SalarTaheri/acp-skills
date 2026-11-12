#!/usr/bin/env bash
# Build an implementer / reviewer / fixer prompt for an Antigravity (agy) worker
# from a superpowers-style plan (headings "## Global Constraints" and "### Task N:").
#
# usage: bash build-prompt.sh <impl|review|fix> <taskNo> <out> \
#          --workdir DIR --plan PLAN.md [--spec SPEC.md] [--base SHA] \
#          [--head SHA] [--issues ISSUES.txt] [--rules RULES.txt] [--extra EXTRA.txt]
#   --plan/--spec : paths relative to --workdir
#   --base        : review/fix only; the commit before the task's first commit
#   --head        : review/fix only; end of the task's range (default HEAD)
#   --issues      : fix only; the accepted review findings
#   --rules       : project hard rules + supervisor overrides (kept for every prompt)
#   --extra       : one-off supervisor context for this run (appended last)
set -euo pipefail
kind=$1; n=$2; out=$3; shift 3
die() { echo "build-prompt: $*" >&2; exit 2; }
warn() { echo "build-prompt: WARNING: $*" >&2; }
wd= plan= spec= base= head=HEAD issues= rules= extra=
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case $1 in
    --workdir) wd=$2;; --plan) plan=$2;; --spec) spec=$2;; --base) base=$2;; --head) head=$2;;
    --issues) issues=$2;; --rules) rules=$2;; --extra) extra=$2;;
    *) die "unknown arg $1";;
  esac; shift 2
done
[ -n "$wd" ] && [ -n "$plan" ] || die "--workdir and --plan are required"
[ -f "$wd/$plan" ] || die "plan not found: $wd/$plan"
[ -z "$spec" ] || [ -f "$wd/$spec" ] || die "spec not found: $wd/$spec"
for f in "$rules" "$extra"; do [ -z "$f" ] || [ -f "$f" ] || die "file not found: $f"; done
case $kind in review|fix)
  [ -n "$base" ] || die "$kind needs --base"
  git -C "$wd" rev-parse --verify -q "$base^{commit}" >/dev/null || die "--base is not a commit: $base"
  git -C "$wd" rev-parse --verify -q "$head^{commit}" >/dev/null || die "--head is not a commit: $head"
  git -C "$wd" merge-base --is-ancestor "$base" "$head" || die "$base is not an ancestor of $head";;
esac
[ "$kind" != fix ] || [ -f "$issues" ] || die "fix needs --issues FILE"
case "$(realpath -m "$out")/" in "$(realpath "$wd")"/*) die "output must be outside the repo (use the scratchpad)";; esac

gc=$(awk '/^## Global Constraints/{f=1;next} /^## /{f=0} f' "$wd/$plan")
task=$(awk -v n="$n" '$0 ~ "^### Task "n"[:. ]"{f=1;print;next} /^### Task /{f=0} /^## /{f=0} f' "$wd/$plan")
[ -n "$task" ] || die "Task $n not found in $plan"
[ -n "$gc" ] || warn "plan has no '## Global Constraints' section"
focus=$(awk '/^## Review Focus/{f=1;next} /^## |^---$/{f=0} f' "$wd/$plan")
printf '%s\n' "$task" | head -1 | grep -qi 'optional' && warn "Task $n is marked optional: confirm the owner approved it"
printf '%s\n' "$task" | grep -q '^- \[x\]' && warn "Task $n has ticked boxes: check whether it is already done"
[ "$kind" != impl ] || printf '%s\n' "$task" | grep -qiE 'commit[^.]*`|git commit' || warn "Task $n gives no commit instruction: put the commit subject in --extra, or say there that it commits nothing (verification-only)"
branch=$(git -C "$wd" symbolic-ref -q --short HEAD || echo "detached at $(git -C "$wd" rev-parse --short HEAD)")

common="Working directory: $wd (branch $branch).${spec:+ Spec: $spec.} Plan: $plan. Read the plan${spec:+ and the spec} in full before starting.
Hard rules: edit files only in this directory (tools may write caches/build outputs elsewhere); never push; never run bare 'git stash' (the stash may be shared with other worktrees); never edit git-ignored local config (e.g. *.properties with machine settings, .env) and never switch off a safety check to make a step pass — report it as BLOCKED instead. The owner has approved this task: the plan's status lines and checkboxes belong to the supervisor; do not stop on them and do not edit them. Builds can be slow: run them, wait for them, never skip them.
${rules:+$(cat "$rules")
}
=== Global Constraints (from the plan) ===
${gc:-(none)}
${focus:+
=== Review Focus (from the plan) ===
$focus
}
=== Task $n (full text from the plan) ===
$task"

case $kind in
impl) intro="You are the implementer for Task $n. Use the superpowers skills test-driven-development and verification-before-completion (invoke them and follow them).
Implement exactly Task $n, nothing from other tasks. If a step does not fit this codebase, make the smallest change that keeps the task's intent and list it under DEVIATIONS. Never weaken, delete or skip a test. Commit as the task says."
tail="=== Final report (required, last thing you print) ===
STATUS: DONE | BLOCKED
COMMITS: <sha subject> per commit
VERIFICATION: each command you ran and its actual result
DEVIATIONS: every difference from the plan text, including any change to local setup, and why (or 'none')
CONCERNS: anything a reviewer should look at (or 'none')";;
review) intro="You are a fresh code reviewer for Task $n. Use the superpowers skill requesting-code-review (invoke it and follow it) to review git range $base..$head against the spec and the plan's Task $n.
Do NOT edit files, commit or change git state. Re-run the task's verification commands yourself; do not trust earlier reports.$( [ "$(git -C "$wd" rev-parse "$head")" = "$(git -C "$wd" rev-parse HEAD)" ] || echo " The range ends before HEAD: run builds/tests in a temporary detached worktree at $head created outside the repo (git worktree add --detach <tmpdir> $head), and remove it afterwards (git worktree remove <tmpdir>).") Check: every step and interface of the task is done exactly; Global Constraints hold; no scope creep; tests are real; commit hygiene."
tail="=== Final report (required, last thing you print) ===
VERDICT: APPROVED | CHANGES_REQUIRED
ISSUES: numbered; each with severity (Critical/Important/Minor), file:line, what is wrong, what must change ('none' if none)
VERIFIED: commands you ran and their results";;
fix) intro="You are a fresh engineer fixing review findings on Task $n (work already committed in $base..$head). Use the superpowers skills test-driven-development and verification-before-completion.
Fix ONLY the issues below, re-run the task's verification, and commit the fix as a separate commit 'fix(task $n): <what>'.
=== Issues to fix ===
$(cat "$issues")"
tail="=== Final report (required, last thing you print) ===
STATUS: DONE | BLOCKED
COMMITS: <sha subject>
FIXED: per issue number, what you changed
VERIFICATION: commands and actual results";;
*) echo "kind must be impl|review|fix" >&2; exit 2;;
esac

{ printf '%s\n%s\n' "$intro" "$common"
  [ -z "$extra" ] || printf '\n=== Supervisor context for this run ===\n%s\n' "$(cat "$extra")"
  printf '\n%s\n' "$tail"; } > "$out"
echo "wrote $out ($(wc -c < "$out") bytes)"
