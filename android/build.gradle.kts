plugins {
    id("com.android.application") version "8.9.2"
    id("org.jetbrains.kotlin.android") version "2.1.21"
    id("org.jetbrains.kotlin.plugin.compose") version "2.1.21"
}

// Package the same offline bundle for development and release installs. The
// existing Android project is a single application module outside mobile/.
val mobile = file("../mobile")
val generatedMobile = layout.buildDirectory.dir("generated/mobile")
val bundleMobile by tasks.registering(Exec::class) {
    workingDir(mobile)
    inputs.files(fileTree(mobile) { exclude("node_modules/**", ".git/**") })
    inputs.file("../frontend/src/agentModel.ts")
    inputs.file("../frontend/src/terminalThemes.ts")
    inputs.file("../frontend/src/profileModel.ts")
    inputs.file("../frontend/src/askModel.ts")
    inputs.file("../frontend/src/harnesses.generated.ts")
    inputs.dir("../web/logos")
    outputs.dir(generatedMobile)
    val output = generatedMobile.get().asFile
    doFirst {
        output.resolve("assets").mkdirs()
        output.resolve("res").mkdirs()
    }
    commandLine("npm", "run", "bundle", "--", "--platform", "android",
        "--bundle-output", output.resolve("assets/index.android.bundle"),
        "--assets-dest", output.resolve("res"))
}
tasks.named("preBuild").configure { dependsOn(bundleMobile) }

android {
    sourceSets["main"].apply {
        assets.srcDir(generatedMobile.map { it.dir("assets") })
        res.srcDir(generatedMobile.map { it.dir("res") })
    }
    namespace = "dev.reflex.phone"
    compileSdk = 35
    defaultConfig {
        applicationId = "dev.reflex.phone"
        minSdk = 30
        targetSdk = 35
        versionCode = 28
        versionName = "2.3.11"
    }
    buildFeatures {
        compose = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("com.facebook.react:react-android:0.81.5")
    implementation("com.facebook.react:hermes-android:0.81.5")
    testImplementation("org.json:json:20240303")
    implementation(platform("androidx.compose:compose-bom:2025.02.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.fragment:fragment:1.8.6")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.webkit:webkit:1.13.0")
    implementation("androidx.window:window:1.3.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    implementation("androidx.media3:media3-exoplayer:1.5.1")
    implementation("androidx.media3:media3-ui:1.5.1")
    implementation("androidx.media3:media3-datasource-okhttp:1.5.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.zxing:core:3.5.3")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.camera:camera-camera2:1.4.2")
    implementation("androidx.camera:camera-lifecycle:1.4.2")
    implementation("androidx.camera:camera-view:1.4.2")
    implementation("net.java.dev.jna:jna:5.15.0@aar")
    testImplementation("net.java.dev.jna:jna:5.15.0")
    testImplementation("junit:junit:4.13.2")
}
