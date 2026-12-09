package com.baiming.animaprompt

import android.content.Context
import java.io.File

class StorageHelper(context: Context) {
    private val stateFile = File(context.filesDir, "app_state.json")

    @Synchronized
    fun loadState(): String {
        return try {
            if (stateFile.isFile) stateFile.readText(Charsets.UTF_8) else ""
        } catch (_: Throwable) {
            ""
        }
    }

    @Synchronized
    fun saveState(json: String) {
        try {
            val tmp = File(stateFile.parentFile, "app_state.json.tmp")
            tmp.writeText(json, Charsets.UTF_8)
            if (stateFile.exists()) stateFile.delete()
            tmp.renameTo(stateFile)
        } catch (_: Throwable) {
            // ignore storage write errors
        }
    }
}
