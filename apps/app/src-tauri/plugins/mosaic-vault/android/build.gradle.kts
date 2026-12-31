import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// Mosaic's Storage Access Framework plugin, built as a library of the app's Android project (src-tauri/gen/android),
// which supplies the Android Gradle plugin and Kotlin.
plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.arturrios.mosaic.vault"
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
    // ActivityResult, for the folder picker's answer.
    implementation("androidx.activity:activity-ktx:1.13.1")
    implementation("androidx.documentfile:documentfile:1.1.0")
    // FileProvider, which hands a file of the vault to the app that opens it. 1.18.0, the release activity-ktx
    // 1.13 already brings: 1.19 and later need compileSdk 37, and this plugin compiles against 36 (renovate.json
    // holds it there: lift the hold with the compileSdk).
    implementation("androidx.core:core:1.18.0")
    testImplementation("junit:junit:4.13.2")
    implementation(project(":tauri-android"))
}
