plugins {
    `kotlin-dsl`
}

gradlePlugin {
    plugins {
        create("pluginsForCoolKids") {
            id = "rust"
            implementationClass = "RustPlugin"
        }
    }
}

repositories {
    google()
    mavenCentral()
}

dependencies {
    compileOnly(gradleApi())
    implementation("com.android.tools.build:gradle:9.5.2")
    // buildSrc's classpath is the parent of every project's: without this, AGP's own Kotlin Gradle plugin (2.2.10)
    // would compile the app and its plugins, which cannot read libraries built with a newer Kotlin (googleid).
    implementation("org.jetbrains.kotlin:kotlin-gradle-plugin:2.5.0")
}

