import { NativeModules } from "react-native";

const clipboard: { copyText(text: string): Promise<void> } = NativeModules.PlumaHubPlatform;

export function copyText(text: string): Promise<void> {
  return clipboard.copyText(text);
}
