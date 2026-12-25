import { useState } from "react";
import { Share, StyleSheet, Text, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { formatUserError } from "@pluma/shared/errors";
import { copyText } from "../../clipboard";
import { Action, ActionRow, Dialog, Message } from "../../ui";
import { useTheme } from "../../theme";

export function ResultActions({ text, name }: { text: string; name: string }) {
  const { colors } = useTheme();
  const [preview, setPreview] = useState(false);
  const copy = useMutation({ mutationFn: copyText });
  const share = useMutation({
    mutationFn: (message: string) => Share.share({ message, title: name }),
  });
  const copied = copy.isSuccess && copy.variables === text;
  return (
    <View style={styles.stack}>
      <ActionRow>
        <Action
          secondary
          label={copied ? "Copiado" : "Copiar resultado e entradas"}
          loading={copy.isPending}
          activity="transfer"
          onPress={() => copy.mutate(text)}
        />
        <Action
          secondary
          label="Compartilhar"
          loading={share.isPending}
          activity="transfer"
          onPress={() => share.mutate(text)}
        />
      </ActionRow>
      <Action variant="ghost" label="Revisar texto do resultado" onPress={() => setPreview(true)} />
      <View style={{ minHeight: 22 }}>
        {copied && <Message>Resultado, entradas utilizadas e referências copiados.</Message>}
      </View>
      {copy.error && (
        <Message error>Não foi possível copiar: {formatUserError(copy.error)}</Message>
      )}
      {share.error && (
        <Message error>Não foi possível compartilhar: {formatUserError(share.error)}</Message>
      )}
      {preview && (
        <Dialog title="Texto do resultado" onClose={() => setPreview(false)}>
          <Text selectable style={[styles.preview, { color: colors.text }]}>
            {text}
          </Text>
        </Dialog>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 8 },
  preview: { fontSize: 15, lineHeight: 23 },
});
