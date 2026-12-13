import { Alert, Linking, PermissionsAndroid } from "react-native";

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
  if (result === PermissionsAndroid.RESULTS.GRANTED) return;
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
