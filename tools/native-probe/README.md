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
`e4f98f19c466584eb886e45e58c826d1d449ced1` (unreleased App v1.9.15-based PR #19 parser-fix candidate).
A full Android checkout, JDK 21, and SDK/Gradle build dependencies are required;
the lightweight Venera asset checkout used by the daily workflow cannot run
this test. Use a fresh runner without source/user credentials. Example:

```sh
# In the source catalog checkout:
CATALOG_ROOT="$PWD"
# APP_CHECKOUT must point to a separate, disposable checkout of the pinned App.
test "$(git -C "$APP_CHECKOUT" rev-parse HEAD)" = e4f98f19c466584eb886e45e58c826d1d449ced1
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
test "$(git -C "$APP_CHECKOUT" rev-parse HEAD)" = e4f98f19c466584eb886e45e58c826d1d449ced1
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
App's JVM tests, not an emulator.

**Current-release compatibility finding:** released v1.9.15
(`f939bd3aa5f031400e5dd33af0e2c14c3e676937`) rejects the current AliceSw
host list in the generic 120-character field reader. App PR #19 fixes the
bounded reader while retaining downstream validation. The native probe is
pinned to that exact **unreleased candidate**; the offline catalog test must
pass against the current repository before claiming native runtime readiness.
This does not certify the older released APK.


## Pixiv novel registration in released App 1.10.5

The new native ID `pixiv_novel` is not present in the previous v5-compatible
candidate. The scheduled workflow also runs an offline JVM job on released
App commit `60cd423d6791ee1e2931a8ab83c8954076490b2a` (1.10.5 / 326).
It verifies the exact published v6 manifest, all script/direct-route bytes,
fresh disk storage, native materialization and source manager registration.
Both `pixiv` and `pixiv_novel` must exist with distinct adapters and the novel
must report login-required capabilities. The released App's own
`PixivNovelSourceTest.seriesAndImages` uses synthetic responses only.
No credentials or live Pixiv calls are used by that job.

The older candidate still runs the existing v5-dependent native metadata
probe for the other sources; it cannot certify the new adapter. The combined
report receives the new registration result only if the separate release job
actually executes both tests successfully. This is distinct from the live
search, reading, discovery, artwork and download statuses, which stay blocked
for the login-required Pixiv novel. The repository does not change the old
engine floor or v5 catalog.
