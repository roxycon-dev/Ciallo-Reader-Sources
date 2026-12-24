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
