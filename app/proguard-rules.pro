# Keep JS bridge methods intact
-keepclassmembers class com.baiming.animaprompt.MainActivity$AndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}
