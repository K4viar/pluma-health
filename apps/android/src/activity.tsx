import { useContext } from "react";
import {
  requireNativeComponent,
  View,
  type ViewProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { ClinicalVisibility } from "./clinical-visibility";
import { useReducedMotion } from "./motion";
import { useTheme } from "./theme";

export type ActivityKind =
  | "load"
  | "search"
  | "ping"
  | "upload"
  | "process"
  | "await"
  | "read"
  | "edit"
  | "analyze"
  | "listen"
  | "respond"
  | "sync"
  | "download"
  | "voice"
  | "voice-transfer"
  | "vault"
  | "transfer"
  | "assemble"
  | "wave"
  | "wave-ping"
  | "wave-upload";

const NativeActivity = requireNativeComponent<
  ViewProps & {
    kind: ActivityKind;
    tint: string;
    level: number;
    paused: boolean;
  }
>("PlumaOxynActivity");

export function ActivityIcon({
  kind = "load",
  size = 18,
  color,
  level = 0.5,
  style,
  paused = false,
}: {
  kind?: ActivityKind | undefined;
  size?: number;
  color?: string;
  level?: number;
  style?: StyleProp<ViewStyle>;
  paused?: boolean;
}) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const visible = useContext(ClinicalVisibility);
  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[{ width: size, height: size, flexShrink: 0 }, style]}
    >
      <NativeActivity
        kind={kind}
        tint={color ?? colors.primary}
        level={level}
        paused={paused || reduced || !visible}
        style={{ flex: 1 }}
      />
    </View>
  );
}
