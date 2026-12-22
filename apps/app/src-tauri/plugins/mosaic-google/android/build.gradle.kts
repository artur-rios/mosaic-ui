import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// Mosaic's Google Sign-In plugin, built as a library of the app's Android project (src-tauri/gen/android), which
// supplies the Android Gradle plugin and Kotlin.
plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.arturrios.mosaic.google"
    compileSdk = 36

    defaultConfig {
        minSdk = 24
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17
    }
}

dependencies {
    // Credential Manager, its Google Play services provider (which Android 13 and earlier need), and the Google ID
    // token credential it answers with.
    implementation("androidx.credentials:credentials:1.6.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.6.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.2.1")
    implementation(project(":tauri-android"))
}
