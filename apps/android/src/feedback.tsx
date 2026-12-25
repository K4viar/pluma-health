import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Icon } from "./icons";
import { useTheme } from "./theme";
import { Banner } from "./ui";

/**
 * Canal consistente de confirmação de salvamento (auditoria de UI, F-41):
 * uma linha de status curta com a hora, que some sozinha, sempre no mesmo
 * lugar reservado abaixo do botão — sucesso não empurra o CTA (F-62) e
 * erro de mutação continua no `Banner` de perigo, nunca silencioso.
 * Sucesso irreversível não usa esta linha: mantém a confirmação explícita
 * da própria tela.
 */
export function useSuccessNotice() {
  const [notice, setNotice] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((message: string) => {
    const time = new Date().toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
    });
    setNotice(`${message} às ${time}.`);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(null), 6000);
  }, []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return { notice, show };
}

/**
 * Espaço reservado de feedback: altura mínima fixa para a linha de sucesso
 * (vazia quando não há nada a dizer), erro no banner de perigo acima dela.
 * Colocar logo abaixo do CTA primário.
 */
export function FeedbackSlot({
  success,
  error,
}: {
  success?: string | null | undefined;
  error?: string | null | undefined;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.slot}>
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <View accessibilityLiveRegion="polite" style={styles.successRow}>
        {success && !error ? (
          <>
            <Icon name="circle-check" size={15} color={colors.successInk} />
            <Text style={[styles.successText, { color: colors.successInk }]}>{success}</Text>
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  slot: { gap: 8 },
  successRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 22,
  },
  successText: { fontSize: 13, fontWeight: "600", flexShrink: 1 },
});
