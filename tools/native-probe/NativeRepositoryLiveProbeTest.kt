package com.example.source.sync

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.example.discover.DiscoverCatalog
import com.example.discover.DiscoverDimension
import com.example.discover.DiscoverQuery
import com.example.source.BookSource
import com.example.source.ComicChapter
import com.example.source.ComicSource
import com.example.source.SearchBook
import com.example.source.SourceException
import com.example.source.SourceManager
import com.example.source.SourceResult
import com.example.source.WholeBookNovelSources
import com.example.source.impl.AutoNovelSource
import com.example.source.impl.IxdzsSource
import com.example.source.impl.MangaDexSource
import com.example.source.impl.PublicNovelSite
import com.example.source.impl.PublicNovelSource
import com.example.source.impl.WebNovelSite
import com.example.source.impl.WebNovelSource
import com.example.source.impl.Wenku8LibrarySource
import com.example.source.impl.isManagedNovelPublicAddress
import com.example.source.isComicSource
import com.example.source.isNovelSource
import com.example.source.js.JsSourceKind
import com.example.source.network.DirectRouteRegistry
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.Proxy
import java.net.UnknownHostException
import java.text.Normalizer
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Authenticator
import okhttp3.CookieJar
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog

/**
 * Test-only, anonymous native metadata audit on the actual pinned App adapters.
 * No user accounts, adult sources, JS execution, or direct-route fallback.
 * The JSON contains only source IDs and finite stage statuses; never raw data.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class NativeRepositoryLiveProbeTest {
    private enum class Status(val label: String) {
        PASSED("passed"), FAILED("failed"), BLOCKED("blocked"),
        NOT_SUPPORTED("not_supported"), NOT_APPLICABLE("not_applicable"),
    }

    private val allStages = listOf(
        "native_app_registration", "search", "detail", "chapter_catalog", "detail_and_catalog",
        "discovery_catalog", "discovery", "discovery_pagination", "online_read_or_file",
        "download_descriptor", "download", "original_image_quality", "inline_artwork",
    )

    private data class Outcome<T>(val value: T?, val status: Status)
    private data class Sample(val keyword: String, val id: String)
    private data class ProbeSpec(val keyword: String, val titles: Set<String>, val hosts: Set<String>)

    private val classicTitles = setOf("西游记", "西遊記", "Journey to the West")
    // Metadata queries only. No result selected solely because it is first.
    // Hosts are reviewed against APK-owned native origins at the pinned commit.
    private fun spec(id: String): ProbeSpec? {
        fun classic(vararg hosts: String) = ProbeSpec("西游记", classicTitles, hosts.toSet())
        return when (id) {
            "auto_novel" -> ProbeSpec("吾輩は猫である", setOf("吾輩は猫である", "我是猫", "我是貓"), setOf("n.novelia.cc"))
            "biquge_co" -> classic("www.biquge.com.co")
            "dingdian888" -> classic("www.dingdian888.com", "m.dingdian888.com")
            "ihuaben" -> classic("www.ihuaben.com", "so.ihuaben.com")
            "ixdzs8" -> classic("ixdzs8.com")
            "mangadex" -> ProbeSpec("Pepper&Carrot", setOf("Pepper&Carrot", "Pepper and Carrot"), setOf("api.mangadex.org"))
            "quanben" -> classic("www.quanben.io")
            "sfacg" -> classic("m.sfacg.com", "s.sfacg.com", "book.sfacg.com")
            "sudugu" -> classic("www.sudugu.cc")
            "wenku8_library" -> classic("wenku8.ywy.moe")
            else -> null
        }
    }

    private fun normalize(value: String): String =
        Normalizer.normalize(value, Normalizer.Form.NFKC).lowercase(Locale.ROOT).filter(Char::isLetterOrDigit)

    private fun validBook(book: SearchBook, id: String): Boolean =
        book.sourceId == id && book.id.isNotBlank() && book.id.length <= 512 && book.title.isNotBlank()

    private fun matchesIdentity(book: SearchBook, id: String, spec: ProbeSpec, sample: Sample?): Boolean =
        validBook(book, id) && (
            if (sample != null) book.id == sample.id
            else {
                val titles = spec.titles.map(::normalize).toSet()
                listOf(book.title, book.novelInfo?.originalTitle.orEmpty()).any { normalize(it) in titles }
            }
        )

    private val blockedMessage = Regex(
        "(?i)(?:HTTP\\s*(?:3[0-9]{2}|401|403|429|451|5[0-9]{2})|captcha|verification|authorization|access denied|" +
            "forbidden|sign[ -]?in required|login required|rate limit|too many requests|paywall|" +
            "拒绝访问|验证|请先登录|需登录|需要登录|未登录|游客没有权限|访问受限|请求过于频繁|付费|购买|会员|" +
            "unexpected native novel host|unexpected native novel url|source probe stopped|source probe budget)",
    )

    private fun classify(error: Throwable, stopped: Boolean = false): Status {
        if (stopped || error is IOException || error is TimeoutCancellationException ||
            error is SourceException.LoginRequired || error is SourceException.LoginError ||
            error is SourceException.NetworkError || error is SourceException.BookNotFound ||
            blockedMessage.containsMatchIn(error.message.orEmpty())
        ) return Status.BLOCKED
        return if (error is SourceException.ParseError) Status.FAILED else Status.BLOCKED
    }

    private fun combine(detail: Status, catalog: Status): Status = when {
        detail == Status.FAILED || catalog == Status.FAILED -> Status.FAILED
        detail == Status.PASSED && catalog == Status.PASSED -> Status.PASSED
        else -> Status.BLOCKED
    }

    private fun overall(checks: Map<String, Status>): Status = when {
        checks.values.any { it == Status.FAILED } -> Status.FAILED
        checks.values.any { it == Status.BLOCKED } -> Status.BLOCKED
        else -> Status.PASSED
    }

    /** Enforce the runner's narrower access rules even if an App helper retries. */
    private class Guard(private val hosts: Set<String>) {
        @Volatile var stopped: Boolean = false
            private set
        private var count = 0
        private var lastRequest = 0L

        fun stop() { stopped = true }

        @Synchronized
        fun permit(url: HttpUrl) {
            if (stopped) throw IOException("Source probe stopped")
            if (!url.isHttps || url.port != 443 || url.host !in hosts ||
                url.username.isNotEmpty() || url.password.isNotEmpty() || url.fragment != null
            ) {
                stop()
                throw IOException("Source probe stopped at unreviewed destination")
            }
            if (++count > 12) {
                stop()
                throw IOException("Source probe budget exhausted")
            }
            // One second between real requests; no parallel probing across sources.
            val waitNanos = TimeUnit.SECONDS.toNanos(1) - (System.nanoTime() - lastRequest)
            if (lastRequest != 0L && waitNanos > 0) TimeUnit.NANOSECONDS.sleep(waitNanos)
            lastRequest = System.nanoTime()
        }

        fun client(): OkHttpClient = OkHttpClient.Builder()
            .proxy(Proxy.NO_PROXY).dns(object : Dns {
                override fun lookup(hostname: String): List<InetAddress> {
                    if (hostname !in hosts) throw UnknownHostException("Source probe stopped at unreviewed host")
                    val addresses = Dns.SYSTEM.lookup(hostname)
                    if (addresses.isEmpty() || addresses.any { !isManagedNovelPublicAddress(it) })
                        throw UnknownHostException("Source probe stopped at non-public address")
                    return addresses
                }
            })
            .protocols(listOf(Protocol.HTTP_1_1))
            .followRedirects(false).followSslRedirects(false)
            .authenticator(Authenticator.NONE).proxyAuthenticator(Authenticator.NONE)
            .cookieJar(CookieJar.NO_COOKIES).cache(null)
            .retryOnConnectionFailure(false)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .callTimeout(25, TimeUnit.SECONDS)
            // Application guard runs before a connection, including any App retry.
            .addInterceptor { chain ->
                permit(chain.request().url)
                val response = chain.proceed(chain.request())
                if (response.code in setOf(401, 403, 429, 451) || response.code >= 500 ||
                    response.header("cf-mitigated") != null) stop()
                response
            }
            // No credentials or non-public sockets, even after inherited builder changes.
            .addNetworkInterceptor { chain ->
                val request = chain.request()
                val address = chain.connection()?.route()?.socketAddress?.address
                if (stopped || request.url != chain.call().request().url ||
                    !request.url.isHttps || request.url.port != 443 ||
                    request.url.host !in hosts || request.url.username.isNotEmpty() ||
                    request.url.password.isNotEmpty() ||
                    listOf("Authorization", "Proxy-Authorization", "Cookie").any { request.header(it) != null } ||
                    address == null || !isManagedNovelPublicAddress(address)) {
                    stop()
                    throw IOException("Source probe stopped at unsafe request")
                }
                chain.proceed(request)
            }.build()
    }

    private suspend fun <T> stage(guard: Guard, call: suspend () -> SourceResult<T>): Outcome<T> {
        if (guard.stopped) return Outcome(null, Status.BLOCKED)
        return try {
            when (val result = withTimeout(35_000) { call() }) {
                is SourceResult.Success -> if (guard.stopped) Outcome(null, Status.BLOCKED)
                    else Outcome(result.data, Status.PASSED)
                is SourceResult.Error -> {
                    val status = classify(result.exception, guard.stopped)
                    if (status == Status.BLOCKED) guard.stop()
                    Outcome(null, status)
                }
            }
        } catch (_: TimeoutCancellationException) {
            guard.stop()
            Outcome(null, Status.BLOCKED)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val status = classify(e, guard.stopped)
            if (status == Status.BLOCKED) guard.stop()
            Outcome(null, status)
        }
    }

    // Same native classes and current v5 managed rules as normal App registration.
    // Bound their actual HTTP transport; this is not a synthetic network fixture.
    private fun adapter(id: String, context: Context, client: OkHttpClient): BookSource? = when (id) {
        "auto_novel" -> AutoNovelSource(context, client = client)
        "wenku8_library" -> Wenku8LibrarySource(context, client = client)
        "ixdzs8" -> IxdzsSource(context, client = client)
        "mangadex" -> MangaDexSource(client = client)
        "biquge_co" -> WebNovelSource(context, WebNovelSite.BIQUGE_CO, client = client)
        "dingdian888" -> WebNovelSource(context, WebNovelSite.DINGDIAN888, client = client)
        "sudugu" -> WebNovelSource(context, WebNovelSite.SUDUGU, client = client)
        "ihuaben" -> PublicNovelSource(context, PublicNovelSite.IHUABEN, client = client)
        "quanben" -> PublicNovelSource(context, PublicNovelSite.QUANBEN, client = client)
        "sfacg" -> PublicNovelSource(context, PublicNovelSite.SFACG, client = client)
        else -> null
    }

    private fun sampleFile(path: String?): Map<String, Sample> {
        if (path.isNullOrBlank()) return emptyMap()
        val file = File(path)
        require(file.isFile && file.length() in 1..256_000)
        val parsed = JSONObject(file.readText())
        require(parsed.optInt("schemaVersion") == 1)
        val samples = parsed.getJSONObject("samples")
        return samples.keys().asSequence().associateWith { id ->
            val sample = samples.getJSONObject(id)
            require(sample.keys().asSequence().toSet() == setOf("keyword", "id", "permission"))
            val keyword = sample.getString("keyword").trim()
            val bookId = sample.getString("id").trim()
            val permission = sample.getString("permission").trim()
            require(keyword.length in 1..120 && bookId.length in 1..512 && permission.length in 1..1000)
            Sample(keyword, bookId)
        }
    }

    private suspend fun probe(
        entry: UnifiedSourceEntry, source: BookSource, discoverSource: BookSource,
        spec: ProbeSpec, sample: Sample?, guard: Guard, checks: MutableMap<String, Status>,
    ) {
        val search = stage(guard) { source.search(sample?.keyword ?: spec.keyword) }
        val rows = search.value.orEmpty().filter { validBook(it, entry.id) }
        checks["search"] = if (search.status == Status.PASSED) {
            if (rows.isNotEmpty()) Status.PASSED else Status.BLOCKED
        } else search.status

        // Only exact-title metadata or an explicitly reviewed stable sample identity.
        // Never open the first returned work merely because some search result exists.
        val matching = rows.filter { matchesIdentity(it, entry.id, spec, sample) }.distinctBy { it.id }.singleOrNull()
        var chapters = emptyList<ComicChapter>()
        if (matching != null && !guard.stopped) {
            val detail = stage(guard) { source.getDetail(matching.id) }
            val matchedDetail = detail.value?.takeIf {
                it.id == matching.id && matchesIdentity(it, entry.id, spec, sample)
            }
            checks["detail"] = if (detail.status == Status.PASSED) {
                if (matchedDetail != null) Status.PASSED else Status.FAILED
            } else detail.status
            val chapterSource = source as? ComicSource
            if (matchedDetail != null && chapterSource != null &&
                (source.capabilities.supportOnlineText || source.capabilities.supportComic)) {
                val catalog = stage(guard) { chapterSource.getChapters(matching.id) }
                chapters = catalog.value.orEmpty()
                checks["chapter_catalog"] = if (catalog.status == Status.PASSED) {
                    if (chapters.isNotEmpty() && chapters.all { it.id.isNotBlank() && it.title.isNotBlank() })
                        Status.PASSED else Status.BLOCKED
                } else catalog.status
            } else if (matchedDetail != null && chapterSource == null) {
                checks["chapter_catalog"] = Status.NOT_SUPPORTED
            }

            // A sample entry is the only permission to request text. An exact-title
            // metadata match alone is never permission. No raw prose leaves memory.
            val chapter = chapters.firstOrNull { !it.external && it.id.isNotBlank() }
            if (sample != null && matchedDetail != null && chapter != null &&
                checks["chapter_catalog"] == Status.PASSED && chapterSource != null &&
                source.capabilities.supportOnlineText) {
                val body = stage(guard) { chapterSource.getChapterText(chapter.id) }
                checks["online_read_or_file"] = if (body.status == Status.PASSED) {
                    val text = body.value.orEmpty()
                    if (text.length > 20 && !blockedMessage.containsMatchIn(text.take(512))) Status.PASSED
                    else Status.BLOCKED
                } else body.status
            }
            if (sample != null && matchedDetail != null && source.capabilities.supportDownload &&
                !source.capabilities.downloadRequiresLogin && entry.kind != JsSourceKind.COMIC) {
                val info = stage(guard) { source.getDownloadInfo(matching.id) }
                checks["download_descriptor"] = if (info.status == Status.PASSED) {
                    if (info.value?.let { it.url.startsWith("https://") && it.format.isNotBlank() } == true)
                        Status.PASSED else Status.BLOCKED
                } else info.status
            }
            // A descriptor or manifest is never actual file bytes. Worker-based
            // downloads and manga media retrieval are not part of this probe.
        }
        checks["detail_and_catalog"] = combine(checks.getValue("detail"), checks.getValue("chapter_catalog"))

        val discovery = stage(guard) { discoverSource.discoverCatalog(resolveDynamic = false) }
        val discoveryCatalog = discovery.value
        val query = discoveryCatalog?.let(::representativeQuery)
        checks["discovery_catalog"] = if (discovery.status == Status.PASSED) {
            if (query != null) Status.PASSED else Status.NOT_SUPPORTED
        } else discovery.status
        if (query != null) {
            val page = stage(guard) { discoverSource.discover(query) }
            val first = page.value
            val firstIds = first?.entries.orEmpty().map { it.book }.filter { validBook(it, entry.id) }.map { it.id }.toSet()
            checks["discovery"] = if (page.status == Status.PASSED) {
                if (first?.supported == false) Status.NOT_SUPPORTED
                else if (firstIds.isNotEmpty()) Status.PASSED
                else Status.BLOCKED
            } else page.status
            if (checks["discovery"] == Status.PASSED && first?.hasMore == true) {
                val nextQuery = query.copy(page = 2, cursor = first.nextCursor, offset = first.entries.size)
                val nextPage = stage(guard) { discoverSource.discover(nextQuery) }
                checks["discovery_pagination"] = if (nextPage.status == Status.PASSED) {
                    val next = nextPage.value
                    val nextIds = next?.entries.orEmpty().map { it.book }.filter { validBook(it, entry.id) }.map { it.id }.toSet()
                    when {
                        next?.supported == false -> Status.FAILED
                        nextIds.isEmpty() -> Status.BLOCKED
                        nextIds.any { it !in firstIds } -> Status.PASSED
                        else -> Status.FAILED
                    }
                } else nextPage.status
            } else if (checks["discovery"] in setOf(Status.PASSED, Status.NOT_SUPPORTED)) {
                checks["discovery_pagination"] = Status.NOT_SUPPORTED
            }
        } else if (checks["discovery_catalog"] == Status.NOT_SUPPORTED) {
            checks["discovery"] = Status.NOT_SUPPORTED
            checks["discovery_pagination"] = Status.NOT_SUPPORTED
        }
    }

    private fun representativeQuery(catalog: DiscoverCatalog): DiscoverQuery? {
        val feed = catalog.feeds.firstOrNull { it.kind == "ranking" || it.kind == "updates" }
            ?: catalog.feeds.firstOrNull()
        if (feed != null) {
            val dimension = if (feed.kind == "ranking") DiscoverDimension.RANKING else DiscoverDimension.UPDATES
            return DiscoverQuery(dimension, feed.range ?: if (dimension == DiscoverDimension.RANKING) "热门" else "最新",
                feedId = feed.id, includeAdult = false)
        }
        val dimension = listOf(DiscoverDimension.UPDATES, DiscoverDimension.RANKING).firstOrNull {
            catalog.declared && catalog.ranges(it).isNotEmpty()
        } ?: return null
        return DiscoverQuery(dimension, catalog.ranges(dimension).first(), includeAdult = false)
    }

    private fun requiredFile(name: String): File {
        val file = File(requireNotNull(System.getenv(name)))
        require(file.isFile)
        return file
    }

    private fun verifiedFile(directory: File, path: String): ByteArray {
        val file = File(directory, path).canonicalFile
        require(file.isFile && file.path.startsWith(directory.canonicalPath + File.separator))
        return file.readBytes()
    }

    @Test fun offlineClassifierAndMetadataIdentityAreConservative() {
        assertEquals(Status.BLOCKED, classify(SourceException.LoginRequired))
        assertEquals(Status.BLOCKED, classify(SourceException.ParseError("HTTP 403 verification required")))
        assertEquals(Status.BLOCKED, classify(SourceException.ParseError("source probe budget exhausted")))
        assertEquals(Status.BLOCKED, classify(SourceException.NetworkError("DNS failed")))
        assertEquals(Status.FAILED, classify(SourceException.ParseError("invalid parser structure")))
        assertEquals(Status.BLOCKED, classify(SourceException.ParseError("invalid parser structure"), stopped = true))
        assertEquals(Status.PASSED, combine(Status.PASSED, Status.PASSED))
        assertEquals(Status.FAILED, combine(Status.FAILED, Status.BLOCKED))
        assertEquals(Status.BLOCKED, combine(Status.PASSED, Status.NOT_SUPPORTED))
        assertEquals(Status.BLOCKED, overall(mapOf("search" to Status.PASSED, "download" to Status.BLOCKED)))
        val spec = requireNotNull(spec("biquge_co"))
        val title = SearchBook(id = "fixed", sourceId = "biquge_co", title = "《西游记》", author = "")
        assertTrue(matchesIdentity(title, "biquge_co", spec, null))
        assertFalse(matchesIdentity(title.copy(title = "西游记现代改编"), "biquge_co", spec, null))
        assertFalse(matchesIdentity(title.copy(sourceId = "another"), "biquge_co", spec, null))
        assertFalse(matchesIdentity(title, "biquge_co", spec, Sample("fixture", "other")))
        val catalog = DiscoverCatalog()
        assertNull(representativeQuery(catalog))
    }

    @Test fun offlinePublishedCatalogsCanBeVerifiedByPinnedAppWithoutNetwork() {
        val context: Context = ApplicationProvider.getApplicationContext()
        val manifestFile = requiredFile("CIALLO_NATIVE_MANIFEST")
        val rawManifest = manifestFile.readBytes()
        val manifest = UnifiedSourceRepoCodec.decode(rawManifest)
        val jsEntries = manifest.sources.filter { it.runtime == UnifiedSourceRuntime.JS && it.status != UnifiedSourceStatus.REMOVED }
        val scripts = jsEntries.associate { entry ->
            requireNotNull(entry.sha256) to verifiedFile(manifestFile.parentFile!!, requireNotNull(entry.scriptPath))
        }
        val routeBytes = manifest.directRoutes?.let { verifiedFile(manifestFile.parentFile!!, it.path) }
        val offlineRoot = File(context.cacheDir, "native-probe-verified-catalog")
        try {
            val verified = UnifiedSourceRepoStore(offlineRoot).commit(rawManifest, manifest, scripts, routeBytes)
            val snapshot = UnifiedSourceMaterializer.buildSnapshot(context, verified)
            assertEquals(manifest.sources.size, snapshot.totalEntries)
            assertEquals(jsEntries.map { it.id }.toSet(), snapshot.activeSources.map { it.id }.toSet())
            if (manifest.directRoutes != null) assertNotNull(snapshot.directRoutes)
        } finally {
            offlineRoot.deleteRecursively()
        }

        // The current published v5 rules must be accepted by the exact App
        // stable verifier; construction is data-only and must never make a request.
        val noNetwork = object : ManagedPublicDocumentTransport {
            override suspend fun page(url: HttpUrl): org.jsoup.nodes.Document =
                throw AssertionError("Offline catalog validation attempted a page request")
            override suspend fun json(url: HttpUrl): String =
                throw AssertionError("Offline catalog validation attempted a JSON request")
        }
        val v5 = ManagedSourceCatalogDecoder.stableVerifier(noNetwork)
            .verify(requiredFile("CIALLO_NATIVE_RUNTIME_V5").readBytes()).sources
        assertTrue("The verified v5 catalog has no source entries", v5.sources.isNotEmpty())
    }

    @Test fun liveNativeMetadataHealth() = runBlocking {
        assumeTrue("Enable the guarded probe only on reviewed scheduled/manual runs",
            System.getenv("CIALLO_NATIVE_LIVE") == "1")
        // Robolectric logging is disabled; never forward application error text.
        ShadowLog.stream = null
        val output = File(requireNotNull(System.getenv("CIALLO_NATIVE_OUTPUT")))
        val selected = System.getenv("CIALLO_NATIVE_SOURCE").orEmpty()
        val rows = linkedMapOf<String, Pair<UnifiedSourceEntry, MutableMap<String, Status>>>()
        var setupStatus = Status.BLOCKED

        fun write(complete: Boolean) {
            val reports = JSONArray()
            rows.values.forEach { (entry, checks) ->
                val checkJson = JSONObject()
                checks.forEach { (key, value) -> checkJson.put(key, value.label) }
                val status = if (entry.status == UnifiedSourceStatus.REMOVED) Status.NOT_APPLICABLE else overall(checks)
                reports.put(JSONObject().put("id", entry.id).put("kind", entry.kind.name.lowercase(Locale.ROOT))
                    .put("runtime", "native").put("status", status.label).put("checks", checkJson))
            }
            output.parentFile?.mkdirs()
            output.writeText(JSONObject().put("schemaVersion", 1)
                .put("nativeAppCommit", "e4f98f19c466584eb886e45e58c826d1d449ced1")
                .put("setupStatus", setupStatus.label).put("complete", complete).put("sources", reports).toString())
        }

        try {
            val context: Context = ApplicationProvider.getApplicationContext()
            val manifestFile = requiredFile("CIALLO_NATIVE_MANIFEST")
            val rawManifest = manifestFile.readBytes()
            val manifest = UnifiedSourceRepoCodec.decode(rawManifest)
            val nativeEntries = manifest.sources.filter { it.runtime == UnifiedSourceRuntime.NATIVE }
            // A JS-only or legacy-only manual filter intentionally returns an empty native report.
            // The source repository's inventory validation rejects genuinely unknown IDs.
            nativeEntries.filter { selected.isBlank() || it.id == selected }.forEach { entry ->
                val checks = allStages.associateWith { Status.BLOCKED }.toMutableMap()
                if (entry.kind != JsSourceKind.COMIC) checks["original_image_quality"] = Status.NOT_SUPPORTED
                if (!entry.supportsInlineArtwork) checks["inline_artwork"] = Status.NOT_SUPPORTED
                if (!entry.supportsDownload) {
                    checks["download"] = Status.NOT_SUPPORTED
                    checks["download_descriptor"] = Status.NOT_SUPPORTED
                }
                rows[entry.id] = entry to checks
            }
            write(complete = false)

            // Verify ALL published v6 script hashes and direct-route table through the
            // actual App store. Constructed JS objects do not execute their scripts.
            val scripts = manifest.sources.filter { it.runtime == UnifiedSourceRuntime.JS && it.status != UnifiedSourceStatus.REMOVED }
                .associate { entry ->
                    requireNotNull(entry.sha256) to verifiedFile(manifestFile.parentFile!!, requireNotNull(entry.scriptPath))
                }
            val routes = manifest.directRoutes?.let { verifiedFile(manifestFile.parentFile!!, it.path) }
            val verified = UnifiedSourceRepoStore(context).commit(rawManifest, manifest, scripts, routes)
            val snapshot = UnifiedSourceMaterializer.buildSnapshot(context, verified)
            UnifiedSourceRepoRegistry.install(snapshot)
            WholeBookNovelSources.updateDynamicIds(snapshot.wholeBookNovelIds)
            snapshot.directRoutes?.let { check(DirectRouteRegistry.installRemote(it)) }

            // Route discovery for v5 directories through the actual App public
            // transport, but share the per-source destination/request/time budget.
            val activeGuard = AtomicReference<Guard?>(null)
            val transport = object : ManagedPublicDocumentTransport {
                override suspend fun page(url: HttpUrl): org.jsoup.nodes.Document {
                    requireNotNull(activeGuard.get()).permit(url)
                    return ManagedPublicHtmlTransport.page(url)
                }
                override suspend fun json(url: HttpUrl): String {
                    requireNotNull(activeGuard.get()).permit(url)
                    return ManagedPublicHtmlTransport.json(url)
                }
            }
            val catalog = ManagedSourceCatalogDecoder.stableVerifier(transport)
                .verify(requiredFile("CIALLO_NATIVE_RUNTIME_V5").readBytes()).sources
            ManagedSourceCatalogRegistry.install(catalog)

            val manager = SourceManager()
            manager.initialize()
            manager.installOfficialCatalogSources(catalog.publicSources, catalog.comickReplacement, catalog.pausedSourceIds)
            manager.installUnifiedRepoSources(snapshot.activeSources, snapshot.pausedIds, snapshot.removedIds)
            val samples = sampleFile(System.getenv("CIALLO_NATIVE_SAMPLES"))
            setupStatus = Status.PASSED
            write(complete = false)

            for ((entry, checks) in rows.values) {
                // No construction of adult/login native adapters, let alone any network request.
                if (entry.status != UnifiedSourceStatus.ACTIVE || entry.adult || entry.loginRequired ||
                    !entry.supportsSearch || entry.insecureTls || entry.id in catalog.pausedSourceIds) continue
                val spec = spec(entry.id) ?: continue
                val guard = Guard(spec.hosts)
                val client = guard.client()
                try {
                    val source = adapter(entry.id, context, client) ?: continue
                    if (source.capabilities.searchRequiresLogin) continue
                    manager.registerSource(source)
                    val actual = manager.getSource(entry.id)
                    if (actual !== source || !manager.availableSources.value.any { it === source } ||
                        (entry.kind == JsSourceKind.COMIC && !source.isComicSource) ||
                        (entry.kind != JsSourceKind.COMIC && !source.isNovelSource)) {
                        checks["native_app_registration"] = Status.BLOCKED
                        continue
                    }
                    checks["native_app_registration"] = Status.PASSED
                    // Same discovery-provider routing rule used by DiscoverViewModel.
                    val discoverSource = if (source is WebNovelSource && source.hasNativeDiscovery) source
                        else catalog.discoveryFor(entry.id) ?: source
                    activeGuard.set(guard)
                    try {
                        withTimeout(130_000) { probe(entry, source, discoverSource, spec, samples[entry.id], guard, checks) }
                    } catch (_: TimeoutCancellationException) {
                        guard.stop()
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // A runner capability/environment problem. Keep unfinished stages blocked.
                } finally {
                    activeGuard.set(null)
                    client.dispatcher.cancelAll()
                    client.connectionPool.evictAll()
                    checks["detail_and_catalog"] = combine(checks.getValue("detail"), checks.getValue("chapter_catalog"))
                    write(complete = false)
                }
                delay(1_000)
            }
        } catch (_: Exception) {
            setupStatus = Status.BLOCKED
            write(complete = false)
            fail("Native probe initialization failed; inspect the static catalog/runner checks")
        } finally {
            UnifiedSourceRepoRegistry.clear()
            WholeBookNovelSources.updateDynamicIds(emptySet())
            DirectRouteRegistry.resetToBuiltIn()
        }
        write(complete = true)
        // This monitoring artifact expresses per-source failure; CI integration
        // decides how to surface it. Do not leak application exception text.
    }
}
