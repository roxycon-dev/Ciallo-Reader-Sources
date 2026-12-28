package com.example.source.sync

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.example.source.SourceManager
import com.example.source.impl.PixivNovelSource
import com.example.source.impl.PixivSource
import com.example.source.js.JsComicSource
import com.example.source.isComicSource
import com.example.source.isNovelSource
import com.example.source.js.JsSourceKind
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
class PixivNovelRegistrationProbeTest {
    @Test
    fun cleanManifestSyncInstallsPixivNovelAndPreservesExistingSources() = runBlocking {
        val context: Context = ApplicationProvider.getApplicationContext()
        val manifestFile = File(requireNotNull(System.getenv("CIALLO_NATIVE_MANIFEST")) {
            "Set CIALLO_NATIVE_MANIFEST to the absolute v6/manifest.json path"
        })
        assertTrue(manifestFile.isFile)
        val manifest = UnifiedSourceRepoCodec.decode(manifestFile.readBytes())
        val nativeEntries = manifest.sources.filter { it.runtime == UnifiedSourceRuntime.NATIVE }
        assertTrue("No native entries in the catalog", nativeEntries.isNotEmpty())

        // Exact released App path: a fresh manager has no sources until the
        // manifest materializes its declared native adapters. No source method
        // is invoked and no credentials or site traffic are needed.
        val sourceManager = SourceManager()
        sourceManager.initialize()
        assertTrue(sourceManager.allSources.value.isEmpty())
        val jsEntries = manifest.sources.filter {
            it.runtime == UnifiedSourceRuntime.JS && it.status != UnifiedSourceStatus.REMOVED
        }
        val scripts = jsEntries.associate { entry ->
            requireNotNull(entry.sha256) to File(manifestFile.parentFile, requireNotNull(entry.scriptPath)).readBytes()
        }
        val routes = manifest.directRoutes?.let { File(manifestFile.parentFile, it.path).readBytes() }
        val store = UnifiedSourceRepoStore(File(context.cacheDir, "pixiv-novel-verified-catalog"))
        val verified = store.commit(manifestFile.readBytes(), manifest, scripts, routes)
        val snapshot = UnifiedSourceMaterializer.buildSnapshot(context, verified)
        val byId = snapshot.activeSources.associateBy { it.id }
        assertEquals("Duplicate source registration ID", snapshot.activeSources.size, byId.size)
        assertEquals(manifest.sources.filter { it.status != UnifiedSourceStatus.REMOVED }.map { it.id }.toSet(), byId.keys)
        assertEquals(manifest.sources.size, snapshot.totalEntries)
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
                assertFalse("Native entry became a JS adapter: ${entry.id}", adapter is JsComicSource)
                when (entry.kind) {
                    JsSourceKind.COMIC -> assertTrue(adapter.isComicSource)
                    JsSourceKind.NOVEL, JsSourceKind.EBOOK -> assertTrue(adapter.isNovelSource)
                }
                val available = sourceManager.availableSources.value.any { it.id == entry.id }
                if (entry.status == UnifiedSourceStatus.PAUSED) assertFalse(available) else assertTrue(available)
            }
        }
        // Distinct stable IDs: the new novel is actually installed from the
        // remote catalog, and it does not replace the older illustration route.
        assertTrue(sourceManager.getSource("pixiv_novel") is PixivNovelSource)
        assertTrue(sourceManager.getSource("pixiv") is PixivSource)
        val novel = requireNotNull(sourceManager.getSource("pixiv_novel"))
        assertTrue(novel.isNovelSource)
        assertTrue(novel.capabilities.searchRequiresLogin)
        assertTrue(novel.capabilities.downloadRequiresLogin)
    }
}
