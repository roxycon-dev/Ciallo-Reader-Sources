# Read-only source health checks

`.github/workflows/source-health.yml` runs at 00:00 and 12:00 UTC (08:00 and
20:00 China Standard Time) and supports `workflow_dispatch`. It is read-only:
the workflow grants only `contents: read`, has no repair job, and never invokes
Copilot or creates branches or pull requests. The manual form can check one
source ID; leaving it blank checks the full inventory. It discovers IDs from
`v6/sources/` every run; legacy-only IDs under `runtime-v5/sources/` remain in
the report. Requests are serialized with a one-second minimum interval, with
bounded runtime and response sizes.

The report appears in the Actions run summary and as a retained artifact. A
source is marked passed only when the supported checks return real content:
search, detail/catalog, novel reading and a valid direct EPUB, or comic reading
and a downloaded image with a recognized format and non-placeholder
dimensions. Response status, content type, size, hash, and a short sanitized
text preview are kept in the audit report artifact; response bodies, cookies,
and request headers are not printed to public workflow logs.

Blocked checks mean the environment or capability is unavailable, not that the
source is broken. In particular, absence of runtime files yields blocked
JavaScript sources and does not fail the audit as a source defect. Actual
source check failures remain visible as failures.

## Authorized Venera runtime snapshot

The App bundles the runtime under `app/src/main/assets/venera/`. Its
`README.txt` identifies `_venera_.js` as the unmodified Venera JS library from
`venera-app/venera-configs` and retains its GPL-3.0 notice. This audit uses the
authorized Ciallo Reader **v1.9.14.2 (versionCode 319)** snapshot at commit
`9ee115980d4551b0dd868fa67342ae111aa04547`; it does not fetch a third-party
archive or use secrets. This is an exact App snapshot, not a separately
published Venera upstream version (the bundled README names an upstream
`@main` URL rather than an immutable upstream tag).

The workflow checks out that immutable App commit, verifies the Git object ID
of each required file, and runs `tools/package_venera_assets.py` to generate a
local deterministic ZIP and an extracted runtime directory under the runner's
temporary directory. The archive is not uploaded or committed. Its SHA-256 and
the individual asset hashes are included in the workflow log for reproducible
comparison. Required files and pinned Git object IDs:

| App path suffix | Git object ID |
| --- | --- |
| `_venera_.js` | `004fcd1d947e91bdc75bb5ade318040c33944018` |
| `source_responses.js` | `d62443b17ccbd6f25711eb753622d515a98614be` |
| `comic_metadata.js` | `d8be42387161a108684d0fa195bdf578f9abd28f` |
| `wnacg_info.js` | `2a3b19ffbd57a14c38675e99c65be16ad2d1bb74` |
| `jm_response.js` | `8097c264928e049ff5e4f18392c1c33104f2ee87` |

For a local reproducible archive, check out the same public App commit and run
from this source repository:

```sh
git clone --filter=blob:none https://github.com/roxycon-dev/Ciallo-Reader.git /tmp/ciallo-reader-app
git -C /tmp/ciallo-reader-app checkout --detach 9ee115980d4551b0dd868fa67342ae111aa04547
python3 -B tools/package_venera_assets.py \
  --app-checkout /tmp/ciallo-reader-app \
  --archive /tmp/ciallo-reader-v1.9.14.2-venera.zip \
  --assets-dir /tmp/venera-app-assets
```

The current local audit environment has no App checkout or runtime assets. If
the pinned source checkout cannot be obtained, the missing files are exactly
those in the table above; the authorized source path is
`Ciallo-Reader/app/src/main/assets/venera/` at the pinned commit. The audit
reports affected JavaScript checks as environment-blocked rather than source
failures.

## Current coverage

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
JavaScript novel sources, but was not exercised in this environment.

Automatic repair remains disabled. Its permissions and trust boundary require
a separate review before any repair-capable workflow is reintroduced.
