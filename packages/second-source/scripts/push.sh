#!/usr/bin/env bash
# Commits second-source/ in the inbox checkout this is run from, with message $1, and pushes it.
# Other runs push to the inbox at any time, so it rebases onto them and tries again.
# Nothing to commit is a success. Fails when the push does, so a caller can stop before spending.
set -euo pipefail

mkdir -p second-source
git add -A -- second-source
if git diff --cached --quiet; then
  echo "Nothing to record."
  exit 0
fi
git commit --quiet -m "$1"
branch="$(git rev-parse --abbrev-ref HEAD)"
for attempt in 1 2 3 4 5; do
  # Renames are off because whole day folders move while the intake adds files to them.
  if git fetch --quiet origin "+refs/heads/${branch}:refs/remotes/origin/${branch}" &&
    git -c merge.directoryRenames=false rebase --quiet "origin/${branch}" &&
    git push --quiet origin "HEAD:refs/heads/${branch}"; then
    exit 0
  fi
  git rebase --abort 2>/dev/null || true
  sleep "$((attempt * ${PUSH_RETRY_SECONDS:-5}))"
done
echo "::error::could not record the second source check in the inbox after 5 attempts"
exit 1
