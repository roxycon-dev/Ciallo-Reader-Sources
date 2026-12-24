# Optional offline native App runtime probe

The v6 manifest declares native ownership for several IDs. Those entries are
registered by the pinned Android App, not executed by the catalog's Node
runner. Scripts located next to native metadata are not downloaded or
materialized as JS by that App.

`NativeRepositoryRegistrationProbeTest.kt` uses the actual pinned App's native
source classes, `SourceManager`, manifest codec and unified materializer. It
tests identity, kind, native route ownership, and paused/removed lifecycle behavior.
It never calls source methods that retrieve books, login, browse, or download.
It is **not** a live test; no live health check should turn green as a result.

Run from a disposable checkout of Ciallo-Reader at commit
`9ee115980d4551b0dd868fa67342ae111aa04547` (App v1.9.14.2).
A full Android checkout, JDK 21, and SDK/Gradle build dependencies are required;
the lightweight Venera asset checkout used by the daily workflow cannot run
this test. Use a fresh runner without source/user credentials. Example:

```sh
# In the source catalog checkout:
CATALOG_ROOT="$PWD"
# APP_CHECKOUT must point to a separate, disposable checkout of the pinned App.
test "$(git -C "$APP_CHECKOUT" rev-parse HEAD)" = 9ee115980d4551b0dd868fa67342ae111aa04547
cp tools/native-probe/NativeRepositoryRegistrationProbeTest.kt \
  "$APP_CHECKOUT/app/src/test/java/com/example/source/sync/"
(
  cd "$APP_CHECKOUT"
  CIALLO_NATIVE_MANIFEST="$CATALOG_ROOT/v6/manifest.json" bash gradlew \
    :app:testDebugUnitTest \
    --tests com.example.source.sync.NativeRepositoryRegistrationProbeTest \
    --tests com.example.source.impl.MangaDexNativeFlowTest \
    --tests com.example.source.impl.ManagedNativeNovelOriginFlowTest \
    --no-daemon
)
```

The existing App fixture tests exercise its MangaDex and managed-native-novel
entry points with synthetic responses only. Keep their results separate from
native registration and live-site status. No emulator or APK installation is
required, but those Gradle tests have not been run on this lightweight machine.
To verify native live behavior independently, use a reviewed per-source public
or expressly authorized sample and the native App methods, without credentials,
verification bypass, access-limit evasion, or automatic fetching of unknown
works. No such samples or live native runner are provided by this probe.

## Guarded native live metadata job

`NativeRepositoryLiveProbeTest.kt` is the scheduled/main/manual native audit
entry point, not the Node runner. It uses the actual App codec, verifies
published v6 manifest/script/direct-route bytes through the App store,
materializes the snapshot, verifies `runtime-v5/catalog.json` through the
stable App decoder, installs both registries, and uses the actual native
App-defined adapters and discovery-provider selection rule. The selected
native adapters use a deliberately narrowed HTTPS client: system DNS only,
public addresses, reviewed native hosts, normal certificate verification,
no redirects, proxies, cookies or authorization, at most 12 requests per
source, one-second spacing and timeouts. Registry direct-route bytes are
validated and installed as App configuration but the probe does not use
them to bypass DNS or access restrictions.

The live test skips native entries flagged adult, login-required,
insecure-TLS, paused, removed, or search-disabled and does not construct
those native adapters. It also blocks unknown native IDs until a reviewed
native origin and adapter are supported. It calls search, detail, chapter
catalog and representative discovery page, and checks pagination when
available. Generic metadata queries only open an unambiguous exact-title
match, never arbitrary first results. No raw search titles, chapter names,
IDs other than the catalog source ID, URL, body, request trace, or exception
text appears in the report. Empty/missing matches, network errors, rate
limits, access gates and request-budget exhaustion are blocked, not
automatically blamed on the source.

Only a reviewed fixed source sample in `tools/live_probe_samples.json` permits
chapter text inspection, with the text kept in memory and not reported.
Retrieving a download descriptor or chapter list is not downloading a file;
download remains blocked until an appropriate bounded file/worker probe is
available. No generic media retrieval or whole-book reads are attempted.
`original_image_quality` and `inline_artwork` remain blocked where supported
unless genuine validation is implemented.

Run PR validation **offline** by copying the two test-only Kotlin files
into the disposable pinned App checkout and running:

```sh
CATALOG_ROOT="$PWD"
test "$(git -C "$APP_CHECKOUT" rev-parse HEAD)" = 9ee115980d4551b0dd868fa67342ae111aa04547
for probe in NativeRepositoryRegistrationProbeTest NativeRepositoryLiveProbeTest; do
  cp "tools/native-probe/$probe.kt" "$APP_CHECKOUT/app/src/test/java/com/example/source/sync/"
done
(
  cd "$APP_CHECKOUT"
  export CIALLO_NATIVE_MANIFEST="$CATALOG_ROOT/v6/manifest.json"
  export CIALLO_NATIVE_RUNTIME_V5="$CATALOG_ROOT/runtime-v5/catalog.json"
  CIALLO_NATIVE_LIVE=0 bash gradlew :app:testDebugUnitTest \
    --tests com.example.source.sync.NativeRepositoryRegistrationProbeTest \
    --tests com.example.source.sync.NativeRepositoryLiveProbeTest \
    --no-daemon
)
```

The live method is skipped in PR mode; the classifier/identity test and
registration test and exact local v5 verification/v6 store-materialization test still run.
The latter uses a transport that throws on any attempted request. This requires the same Android SDK/JDK as the
App's JVM tests, not an emulator. Run actual live checks only from the
reviewed default branch scheduled/manual job. For a one-source diagnostic,
set `CIALLO_NATIVE_SOURCE` to the source ID; omit it to audit eligible native
entries:

```sh
(
  cd "$APP_CHECKOUT"
  export CIALLO_NATIVE_LIVE=1
  export CIALLO_NATIVE_MANIFEST="$CATALOG_ROOT/v6/manifest.json"
  export CIALLO_NATIVE_RUNTIME_V5="$CATALOG_ROOT/runtime-v5/catalog.json"
  export CIALLO_NATIVE_SAMPLES="$CATALOG_ROOT/tools/live_probe_samples.json"
  export CIALLO_NATIVE_OUTPUT="$RUNNER_TEMP/native-source-health.json"
  # Optional: export CIALLO_NATIVE_SOURCE=mangadex
  bash gradlew :app:testDebugUnitTest \
    --tests com.example.source.sync.NativeRepositoryLiveProbeTest \
    --no-daemon
)
```

Status-only JSON uses schemaVersion 1, pinned nativeAppCommit, setupStatus,
complete, and sources, each with an ID, kind, runtime, overall status and
stage-status map. Partial output is refreshed after each source. A report
with complete=false or setupStatus other than passed is an infrastructure
failure, not a completed source audit. Passing a metadata stage never
makes a blocked/full untested native source pass.
