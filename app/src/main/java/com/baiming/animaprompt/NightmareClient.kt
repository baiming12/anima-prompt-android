package com.baiming.animaprompt

import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

object NightmareClient {
    fun buildAuthHeader(auth: String?): String? {
        val value = (auth ?: "").trim()
        if (value.isEmpty()) return null
        if (value.contains(":")) {
            val encoded = Base64.encodeToString(value.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
            return "Basic $encoded"
        }
        val token = value.replace(Regex("^Bearer\\s+", RegexOption.IGNORE_CASE), "").trim()
        return if (token.isNotEmpty()) "Bearer $token" else null
    }

    fun generateImage(reqJson: String): JSONObject {
        return try {
            val req = JSONObject(reqJson)
            val baseUrl = req.optString("baseUrl", "http://127.0.0.1:7860").trim().trimEnd('/')
            val auth = req.optString("auth", "")
            val body = req.getJSONObject("body").toString()

            val conn = (URL("$baseUrl/sdapi/v1/txt2img").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15_000
                readTimeout = 300_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Accept", "application/json")
                buildAuthHeader(auth)?.let { setRequestProperty("Authorization", it) }
            }

            try {
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                if (code !in 200..299) {
                    return JSONObject()
                        .put("ok", false)
                        .put("error", "HTTP $code：${text.take(220).ifEmpty { conn.responseMessage ?: "请求失败" }}")
                }
                val data = JSONObject(text)
                val images = data.optJSONArray("images")
                val first = if (images != null && images.length() > 0) images.optString(0, "") else ""
                if (first.isEmpty()) {
                    return JSONObject().put("ok", false).put("error", "API 返回成功但没有图片")
                }
                var seed: Any = JSONObject.NULL
                val infoStr = data.optString("info", "")
                if (infoStr.startsWith("{")) {
                    try {
                        val infoObj = JSONObject(infoStr)
                        if (infoObj.has("seed")) seed = infoObj.get("seed")
                    } catch (_: Throwable) {}
                }
                JSONObject()
                    .put("ok", true)
                    .put("imageBase64", first)
                    .put("seed", seed)
            } finally {
                conn.disconnect()
            }
        } catch (e: Throwable) {
            JSONObject().put("ok", false).put("error", "连接失败：${e.message ?: e.javaClass.simpleName}")
        }
    }

    fun fetchModels(reqJson: String): JSONObject {
        return try {
            val req = JSONObject(reqJson)
            val baseUrl = req.optString("baseUrl", "http://127.0.0.1:7860").trim().trimEnd('/')
            val auth = req.optString("auth", "")

            val conn = (URL("$baseUrl/sdapi/v1/sd-models").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10_000
                readTimeout = 20_000
                setRequestProperty("Accept", "application/json")
                buildAuthHeader(auth)?.let { setRequestProperty("Authorization", it) }
            }

            try {
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                if (code !in 200..299) {
                    return JSONObject()
                        .put("ok", false)
                        .put("error", "读取模型失败 HTTP $code：${text.take(180)}")
                }
                val arr = JSONArray(text)
                val models = JSONArray()
                for (i in 0 until arr.length()) {
                    val item = arr.opt(i)
                    val name = when (item) {
                        is String -> item
                        is JSONObject -> item.optString("title")
                            .ifEmpty { item.optString("model_name") }
                            .ifEmpty { item.optString("name") }
                            .ifEmpty { item.optString("id") }
                        else -> ""
                    }
                    if (name.isNotEmpty()) models.put(name)
                }
                JSONObject().put("ok", true).put("models", models)
            } finally {
                conn.disconnect()
            }
        } catch (e: Throwable) {
            JSONObject().put("ok", false).put("error", "读取模型失败：${e.message ?: e.javaClass.simpleName}")
        }
    }

    fun saveImageToGallery(context: Context, dataUrlOrBase64: String, filename: String): JSONObject {
        return try {
            val pureBase64 = dataUrlOrBase64.substringAfter("base64,", dataUrlOrBase64).trim()
            val bytes = Base64.decode(pureBase64, Base64.DEFAULT)
            val safeName = filename.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifEmpty { "anima_${System.currentTimeMillis()}.png" }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, safeName)
                    put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/AnimaPrompt")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
                val resolver = context.contentResolver
                val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                    ?: return JSONObject().put("ok", false).put("error", "无法创建相册条目")
                resolver.openOutputStream(uri)?.use { it.write(bytes) }
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            } else {
                @Suppress("DEPRECATION")
                val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "AnimaPrompt")
                if (!dir.exists()) dir.mkdirs()
                FileOutputStream(File(dir, safeName)).use { it.write(bytes) }
            }
            JSONObject().put("ok", true)
        } catch (e: Throwable) {
            JSONObject().put("ok", false).put("error", "保存失败：${e.message ?: e.javaClass.simpleName}")
        }
    }
}
