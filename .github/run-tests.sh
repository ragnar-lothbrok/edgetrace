#!/usr/bin/env bash
# Runs each test file named in TESTS (one per line). Used by action.yml.
set -u
failed=0
ran=0
while IFS= read -r file; do
  file="${file#"${file%%[![:space:]]*}"}"
  file="${file%"${file##*[![:space:]]}"}"
  [ -n "$file" ] || continue
  ran=$((ran + 1))
  echo "::group::$file"
  if [ "${STRICT:-false}" = true ]; then
    node "$EDGETRACE" test --strict -- "$file"
  else
    node "$EDGETRACE" test -- "$file"
  fi
  code=$?
  echo "::endgroup::"
  if [ "$code" -ne 0 ]; then
    echo "::error title=Redirect tests::$file failed. Open its group above to see why."
    failed=1
  fi
done <<< "$TESTS"
if [ "$ran" -eq 0 ]; then
  echo "::error title=Redirect tests::No test file was given."
  exit 2
fi
exit "$failed"
