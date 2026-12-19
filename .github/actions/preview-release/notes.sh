#!/usr/bin/env bash
# Render preview prerelease notes from the current check state.
set -euo pipefail

: "${REPOSITORY:?}"
: "${PR_NUMBER:?}"
: "${PR_URL:?}"
: "${SHA:?}"
: "${MOVING_TAG:?}"
: "${SHA_TAG:?}"

preview_url="${PREVIEW_URL:-pending}"
sanity_state="${SANITY_STATE:-pending}"
sanity_url="${SANITY_URL:-}"
pin_state="${PIN_STATE:-pending}"
pin_url="${PIN_URL:-}"

cat <<EOF
## Preview release

This prerelease is for testing the actions from pull request #${PR_NUMBER} before a production release.

| | |
| --- | --- |
| Pull request | ${PR_URL} |
| Commit | \`${SHA}\` |
| Preview URL | ${preview_url} |
| Sanity | ${sanity_state}${sanity_url:+ ([run](${sanity_url}))} |
| Pinned action check | ${pin_state}${pin_url:+ ([run](${pin_url}))} |

Pin this pull request, or this commit:

\`\`\`
uses: ${REPOSITORY}/actions/token@${MOVING_TAG}
uses: ${REPOSITORY}/actions/token@${SHA_TAG}
\`\`\`

\`${MOVING_TAG}\` moves to the latest commit on the pull request. \`${SHA_TAG}\` stays on this commit.

GitHub shows the pull request checks for \`${SHA}\` on that commit. This release records the preview URL and the Sanity result as they finish.
EOF
