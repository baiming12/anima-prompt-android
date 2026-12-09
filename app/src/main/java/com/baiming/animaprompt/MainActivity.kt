package com.baiming.animaprompt

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private lateinit var tagDb: TagDbHelper
    private lateinit var storage: StorageHelper
    private val ioExecutor = Executors.newCachedThreadPool()

    private var pendingExportContent: String = ""
    private var pendingImportKind: String = ""

    private val pickCsvLauncher = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri == null) return@registerForActivityResult
        ioExecutor.execute {
            val result = try {
                val count = contentResolver.openInputStream(uri)?.use { tagDb.importAnimaCsv(it) }
                    ?: throw IllegalStateException("无法读取所选文件")
                JSONObject().put("ok", true).put("count", count)
            } catch (e: Throwable) {
                JSONObject().put("ok", false).put("error", e.message ?: "导入 CSV 失败")
            }
            callJs("window.__onAndroidCsvImported", result)
        }
    }

    private val exportJsonLauncher = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri: Uri? ->
        if (uri == null) return@registerForActivityResult
        val text = pendingExportContent
        ioExecutor.execute {
            try {
                contentResolver.openOutputStream(uri)?.use { it.write(text.toByteArray(Charsets.UTF_8)) }
            } catch (_: Throwable) {}
        }
    }

    private val importJsonLauncher = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri == null) return@registerForActivityResult
        val kind = pendingImportKind
        ioExecutor.execute {
            val result = try {
                val content = contentResolver.openInputStream(uri)?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
                    ?: throw IllegalStateException("无法读取文件")
                JSONObject().put("ok", true).put("kind", kind).put("content", content)
            } catch (e: Throwable) {
                JSONObject().put("ok", false).put("kind", kind).put("error", e.message ?: "读取 JSON 失败")
            }
            callJs("window.__onAndroidJsonImported", result)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.statusBarColor = Color.parseColor("#1A1826")
        window.navigationBarColor = Color.parseColor("#1A1826")
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }

        storage = StorageHelper(this)
        tagDb = TagDbHelper(this)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#111018"))
            isFocusable = true
            isFocusableInTouchMode = true
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse? {
                    return assetLoader.shouldInterceptRequest(request.url)
                }
            }
            addJavascriptInterface(AndroidBridge(), "AndroidBridge")
        }

        setContentView(webView)
        webView.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")

        tagDb.initAsync {
            runOnUiThread {
                webView.evaluateJavascript("window.__onAndroidDbReady && window.__onAndroidDbReady();", null)
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack()
                else finish()
            }
        })
    }

    private fun callJs(fnName: String, payload: JSONObject) {
        val script = "$fnName && $fnName(${payload});"
        runOnUiThread {
            if (!isFinishing && !isDestroyed) {
                webView.evaluateJavascript(script, null)
            }
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        tagDb.close()
        ioExecutor.shutdownNow()
    }

    inner class AndroidBridge {
        @JavascriptInterface
        fun loadState(): String = storage.loadState()

        @JavascriptInterface
        fun saveState(json: String) {
            storage.saveState(json)
        }

        @JavascriptInterface
        fun copyToClipboard(text: String) {
            runOnUiThread {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("Anima Prompt", text))
            }
        }

        @JavascriptInterface
        fun readClipboard(): String {
            return try {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                val clip = cm.primaryClip
                if (clip != null && clip.itemCount > 0) {
                    clip.getItemAt(0).coerceToText(this@MainActivity)?.toString() ?: ""
                } else {
                    ""
                }
            } catch (_: Throwable) {
                ""
            }
        }

        @JavascriptInterface
        fun getDbStatus(): String = tagDb.getStatusJson()

        @JavascriptInterface
        fun lookupBatch(wordsJson: String): String = tagDb.lookupBatchJson(wordsJson)

        @JavascriptInterface
        fun animaKnows(tag: String): Boolean = tagDb.animaKnows(tag)

        @JavascriptInterface
        fun pickCsvFile() {
            runOnUiThread {
                pickCsvLauncher.launch(arrayOf("text/csv", "text/comma-separated-values", "text/plain", "*/*"))
            }
        }

        @JavascriptInterface
        fun clearCsvFile() {
            tagDb.clearAnimaCsv()
        }

        @JavascriptInterface
        fun exportJson(filename: String, content: String) {
            pendingExportContent = content
            runOnUiThread {
                exportJsonLauncher.launch(filename.ifBlank { "anima-export.json" })
            }
        }

        @JavascriptInterface
        fun importJson(kind: String) {
            pendingImportKind = kind
            runOnUiThread {
                importJsonLauncher.launch(arrayOf("application/json", "text/plain", "*/*"))
            }
        }

        @JavascriptInterface
        fun generateImage(reqJson: String) {
            ioExecutor.execute {
                val result = NightmareClient.generateImage(reqJson)
                callJs("window.__onAndroidGenerateResult", result)
            }
        }

        @JavascriptInterface
        fun fetchModels(reqJson: String) {
            ioExecutor.execute {
                val result = NightmareClient.fetchModels(reqJson)
                callJs("window.__onAndroidModelsResult", result)
            }
        }

        @JavascriptInterface
        fun saveImageToGallery(dataUrlOrBase64: String, filename: String) {
            ioExecutor.execute {
                val result = NightmareClient.saveImageToGallery(this@MainActivity, dataUrlOrBase64, filename)
                callJs("window.__onAndroidSaveImageResult", result)
            }
        }
    }
}
