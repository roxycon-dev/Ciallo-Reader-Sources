package com.example.source.sync

import java.util.Collections

/** Small source-specific data profiles. No origin, HTTP header, token, expression or code. */
internal class ManagedNativeNovel private constructor(private val fields: Map<String, String>) {
    operator fun get(key: String): String? = fields[key]
    fun value(key: String, default: String): String = fields[key] ?: default
    fun forOperation(vararg prefixes: String): ManagedNativeNovel? =
        takeIf { fields.keys.any { key -> prefixes.any { key.startsWith(it) } } }

    fun hasDiscoverRouteOverrides(): Boolean = (1..3).any { fields.containsKey("discoverRoute${it}FromPath") }

    fun discoverPath(path: String): String = (1..3).firstNotNullOfOrNull { index ->
        fields["discoverRoute${index}ToPath"].takeIf { fields["discoverRoute${index}FromPath"] == path }
    } ?: path

    override fun equals(other: Any?): Boolean = other is ManagedNativeNovel && fields == other.fields
    override fun hashCode(): Int = fields.hashCode()

    companion object {
        private val web = setOf(
            "searchPath", "searchParam", "searchCards", "searchTitle", "searchAuthor", "searchSynopsis",
            "detailTitle", "detailAuthor", "detailSynopsis", "catalog", "reader", "nextPage",
        )
        private val publicHtml = web - "nextPage"
        private val discoverHtml = setOf("discoverCards", "discoverLink", "discoverTitle", "discoverAuthor",
            "discoverSynopsis", "discoverCategoryLinks")
        private val discoverRoutes = (1..3).flatMap { listOf("discoverRoute${it}FromPath", "discoverRoute${it}ToPath") }.toSet()
        private val discoverPublicHtml = discoverHtml + "discoverNext" + "discoverCatalogPath" + discoverRoutes
        private val discoverPublicJson = setOf("discoverListKey", "discoverTitleKey") + discoverRoutes
        private val types = mapOf(
            "sudugu" to web + "origin", "biquge_co" to web + "origin", "dingdian888" to web + "origin",
            "xyuzhaiwu" to web + "catalogNextClass",
            "quanben" to publicHtml + setOf("catalogPath", "catalogContentKey") + discoverPublicHtml,
            "sfacg" to publicHtml + setOf("catalogPath") + discoverPublicHtml,
            "ihuaben" to publicHtml - "catalog" + setOf("catalogPath", "catalogListKey", "chapterTitleKey") + discoverPublicHtml,
            "auto_novel" to setOf("searchPath", "searchParam", "searchListKey", "detailPath", "chapterPath",
                "titleKey", "originalTitleKey", "catalogListKey", "chapterTitleKey", "readerKey") + discoverPublicJson,
            "wenku8_library" to setOf("searchPath", "searchParam", "searchListKey", "detailPath", "titleKey",
                "authorKey", "detailSynopsisKey", "downloadLinkKey") + discoverPublicJson + setOf("discoverCategoryListKey", "discoverScoreKey"),
            "ixdzs8" to web - setOf("catalog", "nextPage") + setOf("catalogListKey", "chapterTitleKey") + discoverPublicHtml,
            "xbookcn" to setOf("searchPath", "searchParam", "searchCards", "searchTitle", "searchAuthor", "searchSynopsis",
                "detailTitle", "detailAuthor", "detailSynopsis", "catalog", "reader") + discoverPublicHtml,
            "alicesw" to setOf("searchListKey", "searchTitleKey", "searchAuthorKey", "titleKey", "authorKey", "detailSynopsisKey", "catalogListKey",
                "chapterTitleKey", "readerKey") + (discoverHtml - "discoverCategoryLinks") +
                setOf("discoverListKey", "discoverTitleKey", "discoverCategoryListKey", "discoverHeatCardClass", "discoverHeatIdKey"),
            "copymanga_novel" to setOf("searchListKey", "titleKey", "catalogListKey", "chapterTitleKey",
                "detailSynopsisKey", "searchParam", "searchPath", "detailPath", "catalogPath", "readerEncodingKey"),
            "fanqie" to setOf("searchPath", "searchListKey", "titleKey", "detailTitle", "detailAuthor", "detailSynopsis", "catalogPath", "catalogListKey",
                "chapterTitleKey", "discoverRecommendListKey", "discoverUpdatesListKey", "discoverRankingListKey",
                "discoverTitleKey", "discoverCategoryListKey") + discoverRoutes,
            "zlibrary" to setOf("searchCards", "detailTitle", "detailAuthor", "detailSynopsis"),
        )
        val supportedIds: Set<String> get() = types.keys.toSet()

        private val selectorChain = Regex(" *> *| +")
        private val cssTag = Regex("^[a-zA-Z][a-zA-Z0-9-]{0,20}")
        private val cssAtom = Regex(
            """(?:[A-Za-z][A-Za-z0-9-]{0,20}(?:[.#][A-Za-z_][A-Za-z0-9_-]{0,31}){0,4}|""" +
                """(?:[.#][A-Za-z_][A-Za-z0-9_-]{0,31}){1,4})(?:\[href\])?""",
        )
        private val deniedTags = setOf("html", "head", "body", "template", "script", "style", "noscript", "form", "input",
            "object", "embed", "iframe")
        private val deniedParts = setOf("recommend", "recommendations", "recommended", "related", "advertisement", "ads", "ad",
            "promo", "popular", "featured", "login", "premium", "paywall", "captcha", "hidden", "private",
            "restricted", "admin", "token", "password", "auth", "authorization", "session", "cookie",
            "encoded", "nonce", "ticket", "signature", "delete", "update", "edit", "create", "remove", "upload")
        private fun isDenied(value: String): Boolean =
            value.replace(Regex("([a-z])([A-Z])"), "$1 $2").lowercase().split(Regex("[^a-z]+")).any { it in deniedParts }

        private fun validateSelector(key: String, selector: String) {
            val chain = selectorChain.split(selector)
            require(chain.size in 1..6 && !isDenied(selector) && chain.all {
                cssAtom.matches(it) && cssTag.find(it)?.value?.lowercase() !in deniedTags
            }) { "Invalid source selector" }
            if (key in setOf("searchTitle", "catalog", "nextPage", "discoverLink", "discoverNext", "discoverCategoryLinks")) {
                require(cssTag.find(chain.last())?.value == "a" && chain.last().endsWith("[href]")) { "Expected chapter/book link selector" }
            }
            if (key == "reader") {
                require(chain.any { '.' in it || '#' in it } && chain.none { '[' in it }) { "Expected scoped source content selector" }
            }
        }

        private val dnsLabel = Regex("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
        private val topLevel = Regex("[a-z]{2,24}")
        private val blockedTlds = setOf("local", "localhost", "internal", "lan", "home", "onion", "test", "invalid", "example")
        private fun checkOrigin(value: String) {
            require(value.startsWith("https://")) { "Expected an HTTPS novel origin" }
            val labels = value.removePrefix("https://").split('.')
            require(labels.size >= 2 && labels.all(dnsLabel::matches) && topLevel.matches(labels.last()) &&
                labels.last() !in blockedTlds) { "Expected a canonical public novel hostname" }
        }

        fun decode(id: String, fields: Map<String, String>): ManagedNativeNovel {
            val allowed = requireNotNull(types[id]) { "Unknown native novel source" }
            require(fields.size in 1..24 && allowed.containsAll(fields.keys)) { "Unexpected source field" }
            fields.forEach { (key, value) ->
                require(value.length in 1..120 && value == value.trim() && value.all { it in ' '..'~' })
                when {
                    key == "origin" -> checkOrigin(value)
                    id == "alicesw" && key == "catalogListKey" -> require(value in setOf("data", "chapters")) {
                        "Unexpected AliceSw public directory rows key"
                    }
                    id == "alicesw" && key == "chapterTitleKey" -> require(value in setOf("display_title", "title")) {
                        "Unexpected AliceSw public directory title key"
                    }
                    key == "catalogNextClass" || key == "discoverHeatCardClass" -> require(
                        value.matches(Regex("[A-Za-z_][A-Za-z0-9_-]{0,31}")) && !isDenied(value)
                    ) { "Expected a single public HTML class" }
                    key.endsWith("Path") -> {
                        val discovery = key.startsWith("discover")
                        val inspected = if (discovery) value.replace("/recent/update/list", "/recent/updates/list") else value
                        require((discovery && value == "/" ||
                            value.matches(Regex("/(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*/){0,7}[a-zA-Z0-9_][a-zA-Z0-9_.-]*/?"))) &&
                            !isDenied(inspected) && (id != "quanben" || key != "catalogPath" || value.count { it == '/' } == 1)) { "Invalid same-origin public source path" }
                    }
                    key.endsWith("Key") || key.endsWith("Param") -> {
                        require(value.matches(Regex("[a-zA-Z_][a-zA-Z0-9_]{0,47}")) && !isDenied(value)) {
                            "Invalid source mapping key"
                        }
                    }
                    else -> validateSelector(key, value)
                }
            }
            require(!fields.containsKey("searchCards") || id == "zlibrary" || fields.containsKey("searchTitle")) {
                "A new search container requires a result link selector"
            }
            val discoverySelectors = setOf("discoverCards", "discoverLink", "discoverTitle", "discoverAuthor", "discoverSynopsis")
            require(fields.keys.none { it in discoverySelectors } || setOf("discoverCards", "discoverLink").all(fields::containsKey)) {
                "Managed discovery cards require a scoped result link"
            }
            if ("discoverHeatIdKey" in fields) require(fields["discoverHeatIdKey"] == "id" && "discoverHeatCardClass" in fields)
            val origins = mutableSetOf<String>()
            val replacements = mutableSetOf<String>()
            for (i in 1..3) {
                val from = fields["discoverRoute${i}FromPath"]
                val to = fields["discoverRoute${i}ToPath"]
                require((from == null) == (to == null)) { "Incomplete managed discovery route" }
                if (from != null && to != null) {
                    require(origins.add(from)) { "Duplicate managed discovery route" }
                    replacements += to
                }
            }
            require(origins.intersect(replacements).isEmpty()) { "Chained managed discovery route" }
            return ManagedNativeNovel(Collections.unmodifiableMap(HashMap(fields)))
        }
    }
}
