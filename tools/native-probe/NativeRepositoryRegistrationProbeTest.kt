package com.example.source.sync

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.example.source.BookSource
import com.example.source.SourceManager
import com.example.source.impl.AliceSwSource
import com.example.source.impl.AutoNovelSource
import com.example.source.impl.IxdzsSource
import com.example.source.impl.MangaDexSource
import com.example.source.impl.PixivSource
import com.example.source.impl.PublicNovelSources
import com.example.source.impl.Wenku8LibrarySource
import com.example.source.impl.XbookcnSource
import com.example.source.impl.additionalNovelSources
import com.example.source.isComicSource
import com.example.source.isNovelSource
import com.example.source.js.JsSourceKind
import com.example.source.zlibrary.ZLibrarySource
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Optional offline App-runtime probe. Copies into a disposable checkout of the
 * reviewed App commit; does not access any real site, account, or user folder.
 * Passing verifies native routing/ownership, never a live source operation.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class NativeRepositoryRegistrationProbeTest {
    @Test
    fun nativeEntriesKeepTheirActualAppAdaptersAndAreNotMaterializedAsJs() = runBlocking {
        val context: Context = ApplicationProvider.getApplicationContext()
        val manifestFile = File(requireNotNull(System.getenv("CIALLO_NATIVE_MANIFEST")) {
            "Set CIALLO_NATIVE_MANIFEST to the absolute v6/manifest.json path"
        })
        assertTrue(manifestFile.isFile)
        val manifest = UnifiedSourceRepoCodec.decode(manifestFile.readBytes())
        // Pixiv novels arrived in the released 1.10.5 adapter. This older
        // v5-compatible probe must not claim to instantiate it; the separate
        // release-pinned PixivNovelRegistrationProbeTest verifies that ID.
        val nativeEntries = manifest.sources.filter {
            it.runtime == UnifiedSourceRuntime.NATIVE && it.id != "pixiv_novel"
        }
        assertTrue("No native entries in the catalog", nativeEntries.isNotEmpty())

        // Same native factories as the pinned LibraryViewModel. Factories construct
        // adapters; none of the remote BookSource methods is invoked here.
        val adapters = listOf<BookSource>(
            ZLibrarySource(context),
            AutoNovelSource(context),
            Wenku8LibrarySource(context),
            IxdzsSource(context),
            MangaDexSource(context = context),
            PixivSource(context),
            XbookcnSource(context),
            AliceSwSource(context),
        ) + PublicNovelSources.all(context) + additionalNovelSources(context)
        assertEquals("Duplicate native registration ID", adapters.size, adapters.map { it.id }.toSet().size)
        val byId = adapters.associateBy { it.id }
        val sourceManager = SourceManager()
        sourceManager.initialize()
        adapters.forEach { sourceManager.registerSource(it) }

        // Isolate the native entries; they have no script blob. The actual
        // materializer must consume only lifecycle/capability flags, not construct
        // a JavaScript BookSource for them.
        val subset = manifest.copy(sources = nativeEntries, directRoutes = null)
        val snapshot = UnifiedSourceMaterializer.buildSnapshot(
            context,
            VerifiedUnifiedRepo(subset, emptyMap(), "offline-native-contract-fixture"),
        )
        assertTrue("Native entry unexpectedly became a JS adapter", snapshot.activeSources.isEmpty())
        assertEquals(nativeEntries.size, snapshot.totalEntries)
        sourceManager.installUnifiedRepoSources(snapshot.activeSources, snapshot.pausedIds, snapshot.removedIds)

        nativeEntries.forEach { entry ->
            assertNull("Native entry cannot publish script payload: ${entry.id}", entry.scriptPath)
            assertNull("Native entry cannot publish script digest: ${entry.id}", entry.sha256)
            assertEquals("Native entry cannot publish script size: ${entry.id}", 0, entry.size)
            if (entry.status == UnifiedSourceStatus.REMOVED) {
                assertNull(sourceManager.getSource(entry.id))
            } else {
                val adapter = byId[entry.id]
                assertNotNull("Missing native App adapter: ${entry.id}", adapter)
                requireNotNull(adapter)
                assertSame("Native ownership was not preserved: ${entry.id}", adapter, sourceManager.getSource(entry.id))
                when (entry.kind) {
                    JsSourceKind.COMIC -> assertTrue(adapter.isComicSource)
                    JsSourceKind.NOVEL, JsSourceKind.EBOOK -> assertTrue(adapter.isNovelSource)
                }
                val available = sourceManager.availableSources.value.any { it.id == entry.id }
                if (entry.status == UnifiedSourceStatus.PAUSED) assertFalse(available) else assertTrue(available)
            }
        }
    }
}
