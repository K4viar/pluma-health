import { Alert, Linking, PermissionsAndroid, Platform } from "react-native";

let notificationPermissionAttempted = false;

export async function requireDevicePermission(
  device: "camera" | "microphone",
  signal?: AbortSignal,
) {
  const camera = device === "camera";
  const permission = camera
    ? PermissionsAndroid.PERMISSIONS.CAMERA
    : PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;
  const label = camera ? "a câmera" : "o microfone";
  const result = await PermissionsAndroid.request(permission);
  signal?.throwIfAborted();
  if (result === PermissionsAndroid.RESULTS.GRANTED) {
    if (
      !camera &&
      !notificationPermissionAttempted &&
      Platform.OS === "android" &&
      typeof Platform.Version === "number" &&
      Platform.Version >= 33
    ) {
      notificationPermissionAttempted = true;
      // Best-effort notification permission so Android 13+ displays the persistent
      // recording notification with the quick Stop action; never blocks audio capture
      // or re-prompts repeatedly after the user declined.
      const alreadyGranted = await PermissionsAndroid.check(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
      ).catch(() => false);
      signal?.throwIfAborted();
      if (!alreadyGranted) {
        await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(
          () => undefined,
        );
        signal?.throwIfAborted();
      }
    }
    return;
  }
  if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
    const message = `Permita o acesso para usar ${label} nas configurações do Android.`;
    Alert.alert("Permissão necessária", message, [
      { text: "Agora não", style: "cancel" },
      {
        text: "Abrir configurações",
        onPress: () => void Linking.openSettings().catch(() => undefined),
      },
    ]);
    throw new Error(message);
  }
  throw new Error(`Permita o acesso para usar ${label} e tente novamente.`);
}
