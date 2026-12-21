#!/usr/bin/env bash
# Cloud side of a deploy: after typecheck, tests and build pass, publish the built app for THIS commit on the
# orphan branch "prebuilt" (one commit, replaced each time, so the repository does not grow).
set -euo pipefail
cd "$(dirname "$0")/.."
commit=$(git rev-parse HEAD)
git diff --quiet HEAD || { echo "Uncommitted changes: commit first."; exit 1; }
rm -rf .next && npx next build --webpack >/dev/null
tmp=$(mktemp -d)
tar --exclude=.next/cache -czf "$tmp/next-build.tgz" .next
echo "$commit" > "$tmp/BUILD_COMMIT"
( cd "$tmp" && git init -q && git checkout -q -b prebuilt && git add . && git -c user.name=autostudio -c user.email=build@autostudio.local commit -qm "Build of $commit" )

git fetch -q "$tmp" prebuilt:refs/heads/prebuilt -f
git push -q -f origin prebuilt
rm -rf "$tmp"
echo "Published build of ${commit:0:7} on branch prebuilt."
