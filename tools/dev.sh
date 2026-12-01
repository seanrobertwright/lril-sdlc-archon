#!/usr/bin/env bash
# Validate the pack, typecheck and unit-test its scripts, and run its dry-run
# fixtures.
#
#   tools/dev.sh            # validate the pack, typecheck, unit tests, fixtures
#   tools/dev.sh test NAME  # fixtures for one workflow
#
# Archon loads the repository root as a source pack because it holds
# archon-plugin.json, so validation runs here. Archon finds fixtures only under a
# project's .archon/workflows/, and refuses to load a source pack that also holds
# a copy of itself there. So the fixtures run from a mirror in a throwaway git
# project outside this repository, removed on exit.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"

# Archon 0.17 refuses both copies while the mirror older versions of this script
# made is still here.
rm -rf "$root/.archon/workflows/lril-sdlc"

fixtures() {
  # Global, not local: the EXIT trap runs after this function has returned.
  project="$(mktemp -d "${TMPDIR:-/tmp}/lril-sdlc-fixtures.XXXXXX")"
  trap 'rm -rf "$project"' EXIT
  local mirror="$project/.archon/workflows/lril-sdlc"
  mkdir -p "$mirror"
  for entry in "$root"/* "$root"/.shared; do
    case "$(basename "$entry")" in
      tools|docs|README.md|LICENSE|NOTICE.md|CHANGELOG.md|archon-plugin.json) continue ;;
    esac
    cp -r "$entry" "$mirror/"
  done
  # exec-code fixtures run in a scratch worktree of HEAD, so the mirror is committed.
  # The throwaway repo skips any global hooks.
  git -C "$project" init -q
  git -C "$project" add -A
  git -C "$project" -c core.hooksPath=/dev/null -c user.name=lril-dev -c user.email=lril-dev@localhost \
    commit -q -m mirror
  (cd "$project" && archon workflow test "$1")
}

cd "$root"
case "${1:-all}" in
  test) fixtures "${2:?workflow name}" ;;
  *)
    failed=0
    for yaml in "$root"/*/lril-*.yaml; do
      name="$(basename "$yaml" .yaml)"
      if ! archon validate workflows "$name" >/dev/null 2>&1; then
        archon validate workflows "$name"
        failed=1
      fi
    done
    [ "$failed" -eq 0 ] && echo "validate: every lril workflow loads"
    (cd tools && bunx tsc -p tsconfig.json && echo "typecheck: clean" && bun test)
    fixtures lril-sdlc
    exit "$failed"
    ;;
esac
