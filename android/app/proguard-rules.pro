# Ktor
-keep class io.ktor.** { *; }
-keep class kotlinx.coroutines.** { *; }

# Ktor 引用了 JDK 管理类（Android 上不存在），R8 需要忽略
-dontwarn java.lang.management.**
-dontwarn org.slf4j.impl.StaticLoggerBinder
-dontwarn org.slf4j.impl.**

# OkHttp
-dontwarn okhttp3.**
-dontwarn okio.**
-keep class okhttp3.** { *; }
-keep class okio.** { *; }

# ffmpeg-kit
-keep class com.arthenica.ffmpegkit.** { *; }

# kotlinx.serialization：保留 @Serializable 类的 serializer
-keepattributes *Annotation*, InnerClasses, Signature, EnclosingMethod
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}

# 应用 @Serializable 数据类（VideoFormat/ParseResult/TaskStatus/ProgressMessage 等）
-keep,includedescriptorclasses class com.bilidown.app.**$$serializer { *; }
-keepclassmembers class com.bilidown.app.** {
    *** Companion;
}
-keepclasseswithmembers class com.bilidown.app.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep @kotlinx.serialization.Serializable class com.bilidown.app.** { *; }

# 保留应用所有 public 类与方法（Ktor 路由通过反射调用顶层函数 configureRoutes）
-keep class com.bilidown.app.** { *; }

# 保留 Kotlin 元数据（Ktor 反射查找路由需要）
-keep class kotlin.Metadata { *; }
-keepattributes RuntimeVisibleAnnotations,RuntimeVisibleParameterAnnotations,RuntimeVisibleTypeAnnotations

# 显式保留 WebView @JavascriptInterface 方法，防止 R8 裁剪或重命名
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
