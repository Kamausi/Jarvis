# Optional Android device client

The original Pass 23 Kotlin device bridge is integrated in `native/android-client`. Its build reads this release's `dist/` every time. The phone gets the current dashboard, animated neural core and Browser Lab. The web release and iPhone keep their existing entry points.

## Build on an Android development computer

Use Node 22+, Python 3, JDK 21 and an Android SDK configured for Capacitor 7 (SDK platform 35). The initial dependency installation and Android build need access to npm, Gradle and Maven repositories. The generated Android project and packaged assets live under the client directory. From the repository root:

```sh
cd native/android-client
npm install
npm run android:add
cd android
./gradlew assembleDebug
```

The expected debug APK path is `native/android-client/android/app/build/outputs/apk/debug/app-debug.apk`. Install a locally built debug APK on a connected development device using `adb install -r app/build/outputs/apk/debug/app-debug.apk` from `native/android-client/android`. For subsequent web or Kotlin changes, run `npm run android:sync` from the client directory before rebuilding. A production distribution needs the operator's Android signing configuration. [Capacitor 7 Android installation](https://capacitorjs.com/docs/v7/android) · [Capacitor 7 custom native code](https://capacitorjs.com/docs/v7/android/custom-code)

## Use the device controls

Open **Operations → Android** in the installed package. Each named capability has a native permission toggle. Volume and brightness actions name the percentage and device/app scope. An app-launch confirmation identifies the installed package. The Storage Access Framework picker grants access to an Android-selected folder; a text preview needs an opaque file reference, the read capability and a separate confirmation showing its file, folder and content URI. Revoking a folder invalidates its outstanding references. Text previews are capped at 256 KiB and the file list at 80 direct children.

Notification access requires the Android system permission, a native allowlist of up to twelve launchable packages, and a read confirmation naming those packages. Telemetry reads battery, memory, connectivity, thermal and available CPU counters on demand. Unsupported counters remain unavailable. No microphone, unattended tap driver, root shell or broad storage permission is registered by this client.

The privileged device surface is available only to the foreground dashboard packaged at `https://localhost`. The Browser Lab has no device authority. A WebView with modern main-frame message support is required for native operations. The package disables legacy JavaScript fallback, mutable asset roots and native HTTP/cookie proxies, and uses an allowlist generated from the packaged assets. Operator-opened HTTPS links are handed to the external browser. The local native build serves device controls and its bundled UI offline. For inference, File Vault, memory and workbench APIs, open the Node-served JARVIS dashboard. The native shell does not automatically forward Node requests or credentials.

## Verification

```sh
cd native/android-client
npm run build
npm test
```

The web composition and these tests use Node and Python alone; Android compilation has separate dependencies. Tests compare the bundled dashboard and lab with the source distribution, check that a foreign origin or the lab cannot receive the device facade, and verify that all Kotlin bridge methods use the foreground permission gate. The Python test applies the native patch twice to a generated-project fixture and checks the manifest, Kotlin/Java build target and Android service registration.

The release environment had OpenJDK 21 and successfully built the packaged web assets. It lacked an Android SDK, Gradle, adb and cached Capacitor dependencies. No debug APK, device sensor readings, OEM permission prompts or Pixel 6 Pro performance results were verified in this environment.
