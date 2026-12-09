package com.baiming.animaprompt

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.io.InputStreamReader
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.zip.GZIPInputStream

data class TagRow(
    val name: String,
    val category: Int,
    val postCount: Int,
)

class TagDbHelper(private val context: Context) {
    private val dbFile = File(context.filesDir, "tags.sqlite")
    private val csvCacheFile = File(context.filesDir, "anima_tags.txt")

    @Volatile
    private var db: SQLiteDatabase? = null

    @Volatile
    var available: Boolean = false
        private set

    @Volatile
    var loading: Boolean = true
        private set

    private val hotMap = ConcurrentHashMap<String, List<TagRow>>()
    private val coldCache = ConcurrentHashMap<String, List<TagRow>>()
    private val animaTags = ConcurrentHashMap.newKeySet<String>()
    private val executor = Executors.newSingleThreadExecutor()

    fun initAsync(onReady: () -> Unit) {
        executor.execute {
            try {
                loadSavedAnimaTags()
                ensureDatabaseExtracted()
                openAndWarmup()
            } catch (_: Throwable) {
                available = false
            } finally {
                loading = false
                onReady()
            }
        }
    }

    private fun ensureDatabaseExtracted() {
        if (dbFile.isFile && dbFile.length() > 1_000_000L) return
        val tmp = File(context.filesDir, "tags.sqlite.tmp")
        context.assets.open("tags.sqlite.gz").use { raw ->
            GZIPInputStream(raw).use { gz ->
                FileOutputStream(tmp).use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val read = gz.read(buf)
                        if (read <= 0) break
                        out.write(buf, 0, read)
                    }
                    out.flush()
                }
            }
        }
        if (dbFile.exists()) dbFile.delete()
        tmp.renameTo(dbFile)
    }

    private fun openAndWarmup() {
        if (!dbFile.isFile) return
        val opened = SQLiteDatabase.openDatabase(
            dbFile.absolutePath,
            null,
            SQLiteDatabase.OPEN_READONLY,
        )
        db = opened
        val temp = HashMap<String, MutableList<TagRow>>(32768)
        opened.rawQuery(
            "SELECT cn, name, category, post_count FROM tags ORDER BY post_count DESC LIMIT 40000",
            null,
        ).use { cursor ->
            while (cursor.moveToNext()) {
                val cn = cursor.getString(0) ?: continue
                val name = cursor.getString(1) ?: continue
                val cat = cursor.getInt(2)
                val count = cursor.getInt(3)
                temp.getOrPut(cn) { ArrayList(2) }.add(TagRow(name, cat, count))
            }
        }
        hotMap.putAll(temp)
        available = true
    }

    private fun loadSavedAnimaTags() {
        if (!csvCacheFile.isFile) return
        val loaded = HashSet<String>(32768)
        csvCacheFile.bufferedReader(Charsets.UTF_8).useLines { lines ->
            lines.forEach { line ->
                val clean = line.trim()
                if (clean.isNotEmpty()) loaded.add(clean)
            }
        }
        animaTags.clear()
        animaTags.addAll(loaded)
    }

    fun importAnimaCsv(stream: InputStream): Int {
        val parsed = HashSet<String>(32768)
        BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { reader ->
            while (true) {
                val line = reader.readLine() ?: break
                val trimmed = line.trim()
                if (trimmed.isEmpty()) continue
                val parts = parseSimpleCsvFirstThree(trimmed)
                if (parts.size >= 3) {
                    val tag = parts[0].trim().lowercase().replace(' ', '_')
                    if (tag.isNotEmpty() && tag != "tag" && tag != "name") {
                        parsed.add(tag)
                    }
                }
            }
        }
        if (parsed.isEmpty()) {
            throw IllegalArgumentException("未在 CSV 中解析到有效标签（需包含至少 3 列）")
        }
        val tmp = File(context.filesDir, "anima_tags.txt.tmp")
        tmp.bufferedWriter(Charsets.UTF_8).use { writer ->
            for (tag in parsed) {
                writer.write(tag)
                writer.newLine()
            }
        }
        if (csvCacheFile.exists()) csvCacheFile.delete()
        tmp.renameTo(csvCacheFile)
        animaTags.clear()
        animaTags.addAll(parsed)
        return parsed.size
    }

    private fun parseSimpleCsvFirstThree(line: String): List<String> {
        val result = ArrayList<String>(4)
        val sb = StringBuilder()
        var inQuotes = false
        var i = 0
        while (i < line.length) {
            val c = line[i]
            if (c == '"') {
                if (inQuotes && i + 1 < line.length && line[i + 1] == '"') {
                    sb.append('"')
                    i += 2
                    continue
                }
                inQuotes = !inQuotes
            } else if (c == ',' && !inQuotes) {
                result.add(sb.toString())
                sb.setLength(0)
                if (result.size >= 3) return result
            } else {
                sb.append(c)
            }
            i++
        }
        result.add(sb.toString())
        return result
    }

    fun clearAnimaCsv() {
        animaTags.clear()
        if (csvCacheFile.exists()) csvCacheFile.delete()
    }

    fun animaKnows(tag: String): Boolean {
        if (animaTags.isEmpty()) return false
        val norm = tag.trim().lowercase().replace(' ', '_')
        return animaTags.contains(norm)
    }

    fun getStatusJson(): String {
        val obj = JSONObject()
        obj.put("available", available)
        obj.put("loading", loading)
        obj.put("csvCount", animaTags.size)
        return obj.toString()
    }

    fun lookup(word: String): List<TagRow> {
        if (!available || word.isEmpty()) return emptyList()
        hotMap[word]?.let { return it }
        coldCache[word]?.let { return it }
        val opened = db ?: return emptyList()
        val rows = ArrayList<TagRow>(4)
        try {
            opened.rawQuery(
                "SELECT name, category, post_count FROM tags WHERE cn = ? ORDER BY post_count DESC LIMIT 8",
                arrayOf(word),
            ).use { cursor ->
                while (cursor.moveToNext()) {
                    val name = cursor.getString(0) ?: continue
                    rows.add(TagRow(name, cursor.getInt(1), cursor.getInt(2)))
                }
            }
        } catch (_: Throwable) {
            return emptyList()
        }
        if (coldCache.size < 20000) {
            coldCache[word] = rows
        }
        return rows
    }

    fun lookupBatchJson(wordsJson: String): String {
        val result = JSONObject()
        if (!available) return result.toString()
        val arr = JSONArray(wordsJson)
        for (i in 0 until arr.length()) {
            val word = arr.optString(i, "")
            if (word.isEmpty()) continue
            val rows = lookup(word)
            if (rows.isEmpty()) continue
            val outArr = JSONArray()
            for (r in rows) {
                val item = JSONObject()
                item.put("name", r.name)
                item.put("category", r.category)
                item.put("post_count", r.postCount)
                outArr.put(item)
            }
            result.put(word, outArr)
        }
        return result.toString()
    }

    fun close() {
        try { db?.close() } catch (_: Throwable) {}
        db = null
        executor.shutdownNow()
    }
}
