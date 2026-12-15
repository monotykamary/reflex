plugins {
    id("com.android.application") version "8.9.2"
    id("org.jetbrains.kotlin.android") version "2.1.21"
}

android {
    namespace = "dev.reflex.phone"
    compileSdk = 35
    defaultConfig {
        applicationId = "dev.reflex.phone"
        minSdk = 30
        targetSdk = 35
        versionCode = 3
        versionName = "1.1.1"
    }
    flavorDimensions += "capability"
    productFlavors {
        create("standard") { dimension = "capability" }
        create("control") {
            dimension = "capability"
            versionNameSuffix = "-control"
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.zxing:core:3.5.3")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.camera:camera-camera2:1.4.2")
    implementation("androidx.camera:camera-lifecycle:1.4.2")
    implementation("androidx.camera:camera-view:1.4.2")
    testImplementation("junit:junit:4.13.2")
}
