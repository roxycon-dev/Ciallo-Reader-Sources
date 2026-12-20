# Scheduled source health checks

`.github/workflows/source-health.yml` runs at 00:00 and 12:00 UTC (08:00 and
20:00 China Standard Time) and supports `workflow_dispatch`. It discovers IDs
from `v6/sources/` on every run; legacy-only IDs under `runtime-v5/sources/`
are included in the report rather than silently ignored. Concurrency is capped
at two source checks, requests are serialized with a one-second minimum
interval, and each check has bounded runtime and response sizes.

The report appears in the Actions run summary. A source is only marked passed
when the checks supported by the current runner return real content: search,
detail/catalog, novel reading and a valid direct EPUB, or comic reading and a
downloaded image with a recognized format and non-placeholder dimensions.
Response status, content type, size, hash, and a short sanitized text preview
are kept in the runner's temporary report for AI diagnosis; response bodies,
cookies, and request headers are not printed to public workflow logs.

## Runtime requirements and current coverage

The JavaScript runner must use the same Venera runtime assets as the app. Those
assets are intentionally not committed to this source repository. To enable
live JavaScript checks, add these Actions secrets:

| Secret | Purpose |
| --- | --- |
| `VENERA_APP_ASSETS_URL` | HTTPS URL of a ZIP containing exactly one copy of each required runtime file |
| `VENERA_APP_ASSETS_SHA256` | SHA-256 digest of that ZIP |
| `VENERA_APP_ASSETS_TOKEN` | Optional bearer token if the archive requires authentication |

The ZIP must contain `_venera_.js`, `source_responses.js`,
`comic_metadata.js`, `wnacg_info.js`, and `jm_response.js`. The workflow extracts
only these named files and verifies the archive digest before use. Supply the
runtime release that matches the app version; do not commit runtime bundles or
credentials to this repository.

Native adapters cannot be executed by the repository's Node runner, and the
current runner has no native Android or ebook adapter. These sources are
reported as **blocked**, never passed. Discovery feeds, all pagination paths,
inline artwork, and proof that a chapter image is the site's original rather
than a high-resolution derivative are not yet comprehensively exercised.
Consequently, a fully green all-source report is not possible until those
runtime adapters and checks are supplied. Authentication/CAPTCHA blocks are
reported without attempting to bypass them.

Explicitly uncovered live paths are discovery feeds and their pagination,
native Android adapters, ebook execution, and proof that a comic page is the
site's original image. Direct EPUB validation is implemented for supported
JavaScript novel sources, but was not exercised without the authorized runtime
archive.

## AI repair controls

Only a failed, active JavaScript novel/comic source with no blocked checks is
eligible for a repair. At most one source is attempted per run; additional
failures stay in the report for the next scheduled run. Since original-image
quality is not yet provable generically, comic sources currently remain blocked
and are not eligible. Copilot CLI receives the source's bounded request trace
and may write only `v6/sources/<id>/script.js`; it has no shell tool.
The workflow permits at most two repair attempts, then runs catalog validation,
the complete unit suite, and the live checks again using the same installed
runtime archive and source samples as the pre-repair run. The report fingerprints
the sample keywords, runtime assets, runner, EPUB validator, and lockfile; a
profile mismatch rejects the repair. The target must pass its complete supported
search/detail/read/download chain. Other sources are compared individually:
unchanged pre-existing blockers remain reported but do not veto the repair,
while new failures, lost checks, or any regression in another source reject it.
Only a passing comparison and a source-script-only diff can create a PR. A
sanitized before/after status artifact is attached to the Actions run; raw
request traces are not uploaded. The test suite simulates a parser failure and
source-only repair offline; it does not invoke Copilot or create a PR. The
workflow does not auto-merge.

Copilot CLI uses the Actions `GITHUB_TOKEN` with `copilot-requests: write`.
The repository owner must have an eligible Copilot seat and the account or
organization policy must allow Copilot CLI in Actions. If the built-in token
is unavailable, set an optional `COPILOT_GITHUB_TOKEN` Actions secret with the
Copilot Requests permission. No AI token is stored in this repository.
