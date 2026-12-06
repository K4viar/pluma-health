import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Modal,
  Pressable,
  StyleSheet,
  useAnimatedValue,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { motion } from "@medsuite/design-tokens";

function bezierFromToken(value: string) {
  const match =
    /^cubic-bezier\(\s*([\d.-]+)\s*,\s*([\d.-]+)\s*,\s*([\d.-]+)\s*,\s*([\d.-]+)\s*\)$/u.exec(
      value,
    );
  if (!match) return Easing.bezier(0.2, 0, 0, 1);
  return Easing.bezier(Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]));
}

export const motionDurations = motion.durationsMs;

export const motionEasings = {
  standard: bezierFromToken(motion.easings.standard),
  enter: bezierFromToken(motion.easings.enter),
  exit: bezierFromToken(motion.easings.exit),
  spring: bezierFromToken(motion.easings.spring),
} as const;

const ReducedMotionContext = createContext(false);

export function MotionProvider({ children }: { children: ReactNode }) {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    let active = true;
    async function loadReduceMotion() {
      try {
        const enabled = await AccessibilityInfo.isReduceMotionEnabled();
        if (active) setReduced(enabled);
      } catch {
        return;
      }
    }
    void loadReduceMotion();
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      setReduced(enabled);
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  return <ReducedMotionContext.Provider value={reduced}>{children}</ReducedMotionContext.Provider>;
}

export function useReducedMotion() {
  return useContext(ReducedMotionContext);
}

export function ScalePressable({
  scaleTo = 0.97,
  containerStyle,
  onPressIn,
  onPressOut,
  disabled,
  ...props
}: ComponentProps<typeof Pressable> & {
  scaleTo?: number;
  containerStyle?: StyleProp<ViewStyle>;
}) {
  const reduced = useReducedMotion();
  const scale = useAnimatedValue(1);

  const handlePressIn = (event: GestureResponderEvent) => {
    if (!disabled && !reduced) {
      Animated.timing(scale, {
        toValue: scaleTo,
        duration: 55,
        easing: motionEasings.standard,
        useNativeDriver: true,
      }).start();
    }
    onPressIn?.(event);
  };

  const handlePressOut = (event: GestureResponderEvent) => {
    if (!disabled && !reduced) {
      Animated.timing(scale, {
        toValue: 1,
        duration: 120,
        easing: motionEasings.enter,
        useNativeDriver: true,
      }).start();
    } else {
      scale.setValue(1);
    }
    onPressOut?.(event);
  };

  return (
    <Animated.View style={[containerStyle, { transform: [{ scale }] }]}>
      <Pressable
        {...props}
        disabled={disabled}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
      />
    </Animated.View>
  );
}

export type EntranceVariant = "route" | "push" | "pop" | "surface" | "card";

export function AnimatedEntrance({
  variant = "surface",
  style,
  children,
}: {
  variant?: EntranceVariant;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const progress = useAnimatedValue(reduced ? 1 : 0);

  useEffect(() => {
    if (reduced) {
      progress.setValue(1);
      return undefined;
    }
    progress.setValue(0);
    const duration = variant === "surface" ? motionDurations.fast : motionDurations.normal;
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration,
      easing: motionEasings.enter,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [progress, reduced, variant]);

  const translateStyle: ViewStyle =
    variant === "push"
      ? {
          transform: [
            {
              translateX: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [18, 0],
              }),
            },
          ],
        }
      : variant === "pop"
        ? {
            transform: [
              {
                translateX: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [-18, 0],
                }),
              },
            ],
          }
        : variant === "card"
          ? {
              transform: [
                {
                  translateY: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [10, 0],
                  }),
                },
                {
                  scale: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.97, 1],
                  }),
                },
              ],
            }
          : {
              transform: [
                {
                  translateY: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [variant === "route" ? 8 : 5, 0],
                  }),
                },
              ],
            };

  return (
    <Animated.View style={[style, { opacity: progress }, translateStyle]}>{children}</Animated.View>
  );
}

export function AnimatedDialogCard({
  style,
  children,
}: {
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const progress = useAnimatedValue(reduced ? 1 : 0);

  useEffect(() => {
    if (reduced) {
      progress.setValue(1);
      return undefined;
    }
    progress.setValue(0);
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: motionDurations.normal,
      easing: motionEasings.enter,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [progress, reduced]);

  return (
    <Animated.View
      accessibilityViewIsModal
      importantForAccessibility="yes"
      style={[
        style,
        {
          opacity: progress,
          transform: [
            {
              translateY: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [12, 0],
              }),
            },
            {
              scale: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [0.95, 1],
              }),
            },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

export function AnimatedDrawerModal({
  open,
  privacyVisible,
  backdropColor,
  panelStyle,
  onClose,
  children,
}: {
  open: boolean;
  privacyVisible: boolean;
  backdropColor: string;
  panelStyle?: StyleProp<ViewStyle>;
  onClose: () => void;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const [rendered, setRendered] = useState(open && privacyVisible);
  if (open && privacyVisible && !rendered) setRendered(true);
  if ((!privacyVisible || (!open && reduced)) && rendered) setRendered(false);
  const progress = useAnimatedValue(0);

  useEffect(() => {
    if (!privacyVisible || (!open && reduced)) {
      progress.stopAnimation();
      progress.setValue(0);
      return undefined;
    }
    if (open) {
      if (reduced) {
        progress.setValue(1);
        return undefined;
      }
      const animation = Animated.timing(progress, {
        toValue: 1,
        duration: motionDurations.slow,
        easing: motionEasings.enter,
        useNativeDriver: true,
      });
      animation.start();
      return () => animation.stop();
    }
    if (!rendered) return undefined;
    const animation = Animated.timing(progress, {
      toValue: 0,
      duration: motionDurations.normal,
      easing: motionEasings.exit,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) setRendered(false);
    });
    return () => animation.stop();
  }, [open, privacyVisible, rendered, progress, reduced]);

  if (!rendered || !privacyVisible) return null;

  return (
    <Modal
      visible
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      animationType="none"
      onRequestClose={onClose}
    >
      <Animated.View style={styles.drawerOverlay}>
        <Animated.View
          style={[StyleSheet.absoluteFill, { backgroundColor: backdropColor, opacity: progress }]}
        >
          <Pressable accessibilityLabel="Fechar menu" style={styles.fill} onPress={onClose} />
        </Animated.View>
        <Animated.View
          style={[
            panelStyle,
            {
              transform: [
                {
                  translateX: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-320, 0],
                  }),
                },
              ],
            },
          ]}
        >
          {children}
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}

export function AnimatedSheetModal({
  open,
  privacyVisible,
  backdropColor,
  cardStyle,
  onClose,
  children,
}: {
  open: boolean;
  privacyVisible: boolean;
  backdropColor: string;
  cardStyle?: StyleProp<ViewStyle>;
  onClose: () => void;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const [rendered, setRendered] = useState(open && privacyVisible);
  if (open && privacyVisible && !rendered) setRendered(true);
  if ((!privacyVisible || (!open && reduced)) && rendered) setRendered(false);
  const progress = useAnimatedValue(0);

  useEffect(() => {
    if (!privacyVisible || (!open && reduced)) {
      progress.stopAnimation();
      progress.setValue(0);
      return undefined;
    }
    if (open) {
      if (reduced) {
        progress.setValue(1);
        return undefined;
      }
      const animation = Animated.timing(progress, {
        toValue: 1,
        duration: motionDurations.slow,
        easing: motionEasings.enter,
        useNativeDriver: true,
      });
      animation.start();
      return () => animation.stop();
    }
    if (!rendered) return undefined;
    const animation = Animated.timing(progress, {
      toValue: 0,
      duration: motionDurations.normal,
      easing: motionEasings.exit,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) setRendered(false);
    });
    return () => animation.stop();
  }, [open, privacyVisible, rendered, progress, reduced]);

  if (!rendered || !privacyVisible) return null;

  return (
    <Modal
      visible
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      animationType="none"
      onRequestClose={onClose}
    >
      <Animated.View style={styles.sheetOverlay}>
        <Animated.View
          style={[StyleSheet.absoluteFill, { backgroundColor: backdropColor, opacity: progress }]}
        >
          <Pressable accessibilityLabel="Fechar" style={styles.fill} onPress={onClose} />
        </Animated.View>
        <Animated.View
          style={[
            cardStyle,
            {
              transform: [
                {
                  translateY: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [340, 0],
                  }),
                },
              ],
            },
          ]}
        >
          {children}
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  drawerOverlay: { flex: 1, flexDirection: "row" },
  sheetOverlay: { flex: 1, justifyContent: "flex-end" },
});
