#!/usr/bin/env python3
"""Idempotent Capacitor generated-project patch. Never deletes user files."""
import os, re, shutil, sys, xml.etree.ElementTree as ET
from pathlib import Path
base=Path(__file__).resolve().parents[1]
android=base/'android'; src=base/'native/android'
if not android.is_dir():
    sys.exit('Generate Android scaffold first: npm run android:add')
package=android/'app/src/main/java/dev/jarvis/os';package.mkdir(parents=True,exist_ok=True)
for name in ('MainActivity.kt','JarvisDevicePlugin.kt','JarvisNotificationListener.kt','JarvisTelemetrySampler.kt','JarvisGuiPracticeActivity.kt'):
    target=package/name; content=(src/name).read_bytes()
    if target.exists() and target.read_bytes()!=content:
        backup=target.with_suffix(target.suffix+'.jarvis-prev')
        if not backup.exists(): shutil.copy2(target,backup)
    target.write_bytes(content)
# Remove only the generated sample MainActivity.java, and only if it matches known BridgeActivity template.
old=package/'MainActivity.java'
if old.exists():
    old_text=old.read_text()
    if 'extends BridgeActivity' in old_text and 'registerPlugin(' not in old_text:
        old.rename(package/'MainActivity.java.original')
    else:
        sys.exit('Custom MainActivity.java found; manually merge registration before building')
manifest=android/'app/src/main/AndroidManifest.xml'
if not manifest.is_file(): sys.exit('Expected AndroidManifest.xml is missing')
ET.register_namespace('android','http://schemas.android.com/apk/res/android')
ns='{http://schemas.android.com/apk/res/android}'
tree=ET.parse(manifest); root=tree.getroot()
queries=root.find('queries')
if queries is None: queries=ET.Element('queries');root.insert(0,queries)
exists=False
for intent in queries.findall('intent'):
    action=intent.find('action');category=intent.find('category')
    if action is not None and category is not None and action.get(ns+'name')=='android.intent.action.MAIN' and category.get(ns+'name')=='android.intent.category.LAUNCHER':exists=True
if not exists:
    intent=ET.SubElement(queries,'intent');ET.SubElement(intent,'action',{ns+'name':'android.intent.action.MAIN'});ET.SubElement(intent,'category',{ns+'name':'android.intent.category.LAUNCHER'})
for permission in ('android.permission.ACCESS_NETWORK_STATE','android.permission.MODIFY_AUDIO_SETTINGS'):
    if not any(e.get(ns+'name')==permission for e in root.findall('uses-permission')):
        root.insert(0,ET.Element('uses-permission',{ns+'name':permission}))
app=root.find('application')
if app is None:sys.exit('Manifest lacks application')
practice=next((s for s in app.findall('activity') if s.get(ns+'name')=='.JarvisGuiPracticeActivity'),None)
if practice is None: practice=ET.SubElement(app,'activity',{ns+'name':'.JarvisGuiPracticeActivity'})
practice.set(ns+'exported','true')
practice.set(ns+'permission','android.permission.DUMP')
practice.set(ns+'launchMode','singleTop')
service=next((s for s in app.findall('service') if s.get(ns+'name')=='.JarvisNotificationListener'),None)
if service is None:
    service=ET.SubElement(app,'service',{ns+'name':'.JarvisNotificationListener',ns+'label':'JARVIS notification access',ns+'exported':'false',ns+'permission':'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE'})
    filt=ET.SubElement(service,'intent-filter');ET.SubElement(filt,'action',{ns+'name':'android.service.notification.NotificationListenerService'})
# The packaged client uses assets and Android intents. All networked backend services have their own browser entry point.
app.set(ns+'usesCleartextTraffic','false')
app.set(ns+'allowBackup','false')
tree.write(manifest,encoding='utf-8',xml_declaration=True)
# Capacitor generates Java-only Gradle config; Kotlin source must be compiled intentionally.
app_gradle=android/'app/build.gradle'
root_gradle=android/'build.gradle'
if not (app_gradle.exists() and root_gradle.exists()):sys.exit('Gradle build files are missing')
app_text=app_gradle.read_text()
if "apply plugin: 'kotlin-android'" not in app_text:
    if "apply plugin: 'com.android.application'" not in app_text:sys.exit('Nonstandard Gradle file; configure Kotlin manually')
    app_text=app_text.replace("apply plugin: 'com.android.application'", "apply plugin: 'com.android.application'\napply plugin: 'kotlin-android'",1)
if "androidx.documentfile:documentfile" not in app_text:
    if 'dependencies {' not in app_text:sys.exit('Cannot locate dependencies block')
    app_text=app_text.replace('dependencies {',"dependencies {\n    implementation 'androidx.documentfile:documentfile:1.0.1'",1)
# Capacitor 7 compiles Java for JDK 21. Set the same target for Kotlin tasks.
if 'jarvis-native-jvm-target' not in app_text:
    app_text += '\n// jarvis-native-jvm-target\nkotlin { jvmToolchain(21) }\nandroid { kotlinOptions { jvmTarget = "21" } }\n'
if app_text != app_gradle.read_text():
    backup=app_gradle.with_suffix('.gradle.jarvis-prev')
    if not backup.exists():shutil.copy2(app_gradle,backup)
    app_gradle.write_text(app_text)
root_text=root_gradle.read_text()
if 'org.jetbrains.kotlin:kotlin-gradle-plugin' not in root_text:
    if 'dependencies {' not in root_text:sys.exit('Cannot locate buildscript dependencies; configure Kotlin manually')
    root_text=root_text.replace('dependencies {',"dependencies {\n        classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.0.21'",1)
if root_text!=root_gradle.read_text():
    backup=root_gradle.with_suffix('.gradle.jarvis-prev')
    if not backup.exists():shutil.copy2(root_gradle,backup)
    root_gradle.write_text(root_text)
print('Android registration, Kotlin Gradle support, package visibility, and notification service patched.')
