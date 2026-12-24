import { useEffect, useState } from "react";
import {
  Animated,
  StyleSheet,
  View,
  useAnimatedValue,
  type DimensionValue,
  type ViewStyle,
} from "react-native";
import { useReducedMotion } from "./motion";
import { useTheme } from "./theme";

/**
 * Espera de rede no formato do conteúdo que vai chegar (auditoria de UI,
 * F-03/F-50). Um formato por família de tela — lista, cartão e detalhe —
 * reutilizado via `Load` (prop `skeleton`) e nos poucos carregamentos que
 * não passam pelo `Load` (curva do MedCalc, faixa de segurança).
 *
 * Regras: só para espera real de rede; as barras aparecem após um atraso
 * curto anti-piscada, mas o espaço já fica reservado desde o primeiro
 * quadro para o conteúdo não empurrar o CTA ao chegar; com redução de
 * movimento do sistema as barras ficam estáticas (sem pulse); o skeleton
 * nunca afirma conteúdo clínico — são só caixas neutras, e o leitor de
 * tela ouve apenas "Carregando…".
 */
export type SkeletonFormat = "list" | "card" | "detail";

const revealDelayMs = 180;

function useDelayedReveal() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), revealDelayMs);
    return () => clearTimeout(timer);
  }, []);
  return visible;
}

function usePulse() {
  const reduced = useReducedMotion();
  const opacity = useAnimatedValue(1);
  useEffect(() => {
    if (reduced) {
      opacity.setValue(1);
      return undefined;
    }
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.45,
          duration: 700,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 700,
          useNativeDriver: true,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [opacity, reduced]);
  return opacity;
}

function Bar({
  width,
  height = 12,
  style,
}: {
  width: DimensionValue;
  height?: number;
  style?: ViewStyle;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.bar,
        { width, height, backgroundColor: colors.surfaceSubtle, borderColor: colors.border },
        style,
      ]}
    />
  );
}

function SkeletonShell({ minHeight, children }: { minHeight: number; children: React.ReactNode }) {
  const visible = useDelayedReveal();
  const opacity = usePulse();
  return (
    <View
      accessibilityLiveRegion="polite"
      accessibilityLabel="Carregando…"
      style={[styles.shell, { minHeight }]}
    >
      <Animated.View
        importantForAccessibility="no-hide-descendants"
        style={[styles.shellInner, { opacity: visible ? opacity : 0 }]}
      >
        {children}
      </Animated.View>
    </View>
  );
}

/** Linhas no formato da `Row` (minHeight 48, avatar/ícone + título + detalhe). */
export function SkeletonList({ rows = 3 }: { rows?: number | undefined }) {
  const { colors } = useTheme();
  const widths = ["62%", "48%", "55%", "40%"] as const;
  return (
    <SkeletonShell minHeight={rows * 48}>
      {Array.from({ length: rows }, (_, index) => (
        <View
          key={index}
          style={[
            styles.listRow,
            index < rows - 1 && {
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: colors.border,
            },
          ]}
        >
          <Bar width={36} height={36} style={styles.listAvatar} />
          <View style={styles.listCopy}>
            <Bar width={widths[index % widths.length] ?? "55%"} height={14} />
            <Bar width="38%" height={11} />
          </View>
        </View>
      ))}
    </SkeletonShell>
  );
}

/** Cartões empilhados (visão geral da biblioteca, painéis de estatística). */
export function SkeletonCard({ cards = 2 }: { cards?: number | undefined }) {
  const { colors } = useTheme();
  return (
    <SkeletonShell minHeight={cards * 92 + (cards - 1) * 12}>
      {Array.from({ length: cards }, (_, index) => (
        <View
          key={index}
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <Bar width="45%" height={14} />
          <Bar width="78%" height={12} />
          <Bar width="58%" height={12} />
        </View>
      ))}
    </SkeletonShell>
  );
}

/** Detalhe/formulário: título, linhas de texto e um bloco de ação. */
export function SkeletonDetail() {
  return (
    <SkeletonShell minHeight={196}>
      <View style={styles.detail}>
        <Bar width="52%" height={18} />
        <Bar width="88%" height={12} />
        <Bar width="74%" height={12} />
        <Bar width="64%" height={12} />
        <Bar width="100%" height={44} style={styles.detailAction} />
      </View>
    </SkeletonShell>
  );
}

export function Skeleton({
  format = "list",
  rows,
}: {
  format?: SkeletonFormat;
  rows?: number | undefined;
}) {
  if (format === "card") return <SkeletonCard cards={rows} />;
  if (format === "detail") return <SkeletonDetail />;
  return <SkeletonList rows={rows} />;
}

const styles = StyleSheet.create({
  shell: { justifyContent: "flex-start" },
  shellInner: {},
  bar: { borderRadius: 6, borderWidth: StyleSheet.hairlineWidth },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingVertical: 11,
    paddingHorizontal: 4,
  },
  listAvatar: { borderRadius: 10, flexShrink: 0 },
  listCopy: { flex: 1, minWidth: 0, gap: 6 },
  card: { borderRadius: 12, borderWidth: 1, padding: 12, gap: 8, minHeight: 92, marginBottom: 12 },
  detail: { gap: 10 },
  detailAction: { borderRadius: 10, marginTop: 6 },
});
