# Read-only source health checks

`.github/workflows/source-health.yml` runs at 00:00 and 12:00 UTC (08:00 and
20:00 China Standard Time) and supports `workflow_dispatch`. It is read-only:
the workflow grants only `contents: read`, has no repair job, and never invokes
Copilot or creates branches or pull requests. The manual form can check one
source ID; leaving it blank checks the full inventory. On pull requests the
workflow runs repository and local synthetic fixture tests only. Actual network
probes run from the reviewed default branch on schedule or manual dispatch. It discovers IDs from
`v6/sources/` every run; legacy-only IDs under `runtime-v5/sources/` remain in
the report. Requests are serialized with a one-second minimum interval, with
bounded runtime and response sizes.

The scheduled/manual report appears in the Actions run summary and as a retained artifact. It
contains source IDs, overall/check statuses, and status counts only. Raw
responses, previews, URLs, request headers, cookies, hashes, and diagnostic
traces are not included in the report artifact. A source is marked passed only
when all required supported checks have evidence. Metadata, representative
discovery, pagination, actual content, direct EPUB, image transport, and original
quality are separate checks. A valid image download does not prove original
quality; an image transform required by the App is not silently skipped.

Blocked checks mean the environment or capability is unavailable, not that the
source is broken. In particular, absence of runtime files yields blocked
JavaScript sources and does not fail the audit as a source defect. Actual
source check failures remain visible as failures.

## Authorized Venera runtime snapshot

The App bundles the runtime under `app/src/main/assets/venera/`. Its
`README.txt` identifies `_venera_.js` as the unmodified Venera JS library from
`venera-app/venera-configs` and retains its GPL-3.0 notice. This audit uses the
authorized Ciallo Reader **v1.10.5 release (versionCode 326)** snapshot at commit
`60cd423d6791ee1e2931a8ab83c8954076490b2a`; it does not fetch a third-party
archive or use secrets. The six required Venera assets have unchanged Git blob
IDs relative to the previous pin. This is an exact App snapshot, not a separately
published Venera upstream version (the bundled README names an upstream
`@main` URL rather than an immutable upstream tag).

The workflow checks out that immutable App commit, verifies the Git object ID
of each required file, and runs `tools/package_venera_assets.py` to generate a
local deterministic ZIP and an extracted runtime directory under the runner's
temporary directory. The archive and asset hashes are not included in the
report or workflow summary. Required files and pinned Git object IDs:

| App path suffix | Git object ID |
| --- | --- |
| `_venera_.js` | `004fcd1d947e91bdc75bb5ade318040c33944018` |
| `source_responses.js` | `d62443b17ccbd6f25711eb753622d515a98614be` |
| `comic_metadata.js` | `d8be42387161a108684d0fa195bdf578f9abd28f` |
| `discover_bridge.js` | `d0851a4b01ebc514d870619fa8c77a750a469726` |
| `wnacg_info.js` | `2a3b19ffbd57a14c38675e99c65be16ad2d1bb74` |
| `jm_response.js` | `8097c264928e049ff5e4f18392c1c33104f2ee87` |

For a local reproducible archive, check out the same public App commit and run
from this source repository:

```sh
git clone --filter=blob:none https://github.com/roxycon-dev/Ciallo-Reader.git /tmp/ciallo-reader-app
git -C /tmp/ciallo-reader-app checkout --detach 60cd423d6791ee1e2931a8ab83c8954076490b2a
python3 -B tools/package_venera_assets.py \
  --app-checkout /tmp/ciallo-reader-app \
  --archive /tmp/ciallo-reader-v1.10.5-venera.zip \
  --assets-dir /tmp/venera-app-assets
```

For local runs, if the pinned App checkout cannot be obtained, the missing
files are exactly those in the table above; the authorized source path is
`Ciallo-Reader/app/src/main/assets/venera/` at the pinned commit. The audit
reports affected JavaScript checks as environment-blocked rather than source
failures.

## Coverage and sample selection

The audit enumerates all v6 IDs and legacy-only IDs. Every currently active
source ID receives a separate anonymous HTTPS entry connectivity result (even
when its content operations require login or age verification). The current
inventory has 41 IDs: 40 active mapped origins and one removed. Shared service
origins reuse a single bounded HEAD request; removed sources are explicitly
not applicable. The probe verifies public DNS/TLS, sends HEAD to the configured
origin, and reads only the HTTP status line. It does not follow redirects,
retrieve page bodies, supply credentials, or work around verification. New
IDs enter the inventory automatically; an unrecognized endpoint is explicitly
blocked with a reason rather than omitted. The daily summary shows active
IDs and the count for which a connection was attempted. This is independent
of actual search, reading and download results.

Registry entries with
`runtime: native` are checked against the v6 manifest and pinned App's
registration/materializer files. Matching the App's native routing is a static
contract check, not a live pass. Native companion scripts are not installed
as JavaScript by App v1.10.5. The existing GitHub JVM live job uses the actual candidate App
constructors, SourceManager, v6 manifest and verified runtime-v5 catalog. On PRs
it runs offline registration/classification tests only; on main it executes
permitted public native metadata probes, emits a status-only report, and the
main audit combines these observations with JavaScript checks. The existing
native live metadata job remains pinned to candidate `e4f98f19`: the v1.10.5
v5 decoder still limits raw native fields to 120 characters, while the current
AliceSw hosts field is 213 characters. The separate release-pinned Pixiv novel
job proves clean v6 storage/materialization and local series/search/text/image
fixtures using v1.10.5, without changing or claiming to validate v5. A passed
job records `native_app_registration` for `pixiv_novel` in the combined report.
Both Pixiv IDs share their anonymous entry HEAD; login-required reading and
download remain blocked without live authorized samples. See
[native-probe/README.md](native-probe/README.md). If the native JVM fails to
start, static routing is still reported and live native stages remain blocked.
Native content still needs reviewed exact sample coverage; registration or
metadata alone never certifies reading or download.

For non-authenticated, non-adult JavaScript sources the default run probes
public search, detail/catalog metadata, one representative public discovery
route using the pinned App discovery bridge, and page 2 where advertised.
No chapter text, image or download is fetched from an arbitrary search result.
Login-required and age-restricted sources report blocked instead of trying
to bypass verification. Public metadata can still be blocked by the upstream
network or a challenge, and another site's successful result does not
establish this source's health.

Content probes require a reviewed fixed sample in
`tools/live_probe_samples.json`. Add an entry keyed by source ID only after
confirming that the exact public or expressly authorized work is non-adult,
that its original-site reading and download are permitted, and that the ID
and search term refer to the same work. For example, the following is a
**synthetic illustration, not a real source or sample**:

```json
{
  "schemaVersion": 1,
  "samples": {
    "demo": {
      "keyword": "Fixture story",
      "id": "fixture-book-id",
      "permission": "Owner-authorized synthetic fixture; reading and download permitted"
    }
  }
}
```

Do not enter accounts, tokens, cookies, or personal data. An absent reviewed
sample or a missing exact search hit is blocked; the runner never silently
substitutes a different title. The initial registry is empty pending review
of real per-source samples. It can be extended in a normal PR without
changing the App or workflow. The local synthetic integration tests exercise
actual bridge calls, pagination, image bytes, and complete/missing-chapter EPUBs without contacting real sites.

This is a bounded health check, not exhaustive verification of every book,
all categories, all pages, inline artwork, login paths or every download.
Where a claimed capability is not exercised it is blocked, rather than
reported passed. Actual environment preparation/fixture failures fail the
workflow instead of presenting an all-blocked audit as a working runtime.
No credentials, secrets, source modifications or automatic merges occur.
Automatic AI repair remains disabled until a separate reviewed repair path
can reliably distinguish source defects from environment and access blocks.
