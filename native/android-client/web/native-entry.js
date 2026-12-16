// Capacitor 7 injects its registered plugin proxies into Capacitor.Plugins.
(() => {
const Capacitor=window.Capacitor;

// The Android origin and top-level restriction also apply inside the native WebView.
if (window === window.top && location.origin === 'https://localhost' && ['/', '/index.html'].includes(location.pathname)
    && Capacitor?.getPlatform?.() === 'android' && Capacitor.Plugins?.JarvisDevice) {
  const device=Capacitor.Plugins.JarvisDevice;
  const methods=['capabilities','deviceStatus','telemetrySnapshot','policyStatus','requestCapability','setMediaVolume',
    'setWindowBrightness','listApps','launchApp','pickFolder','listFolders','listFolderEntries','readDocumentText',
    'revokeFolder','notificationStatus','setNotificationApps','openNotificationSettings','listNotifications'];
  window.JARVISNative=Object.freeze(Object.fromEntries(methods.map(method=>[method,args=>device[method](args??{})])));
  window.dispatchEvent(new CustomEvent('jarvis-native-ready'));
}
})();
