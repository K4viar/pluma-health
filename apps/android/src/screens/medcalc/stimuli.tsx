import { useContext, useState } from "react";
import { Image, Linking, Modal, ScrollView, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import readingCard from "@pluma/medcalc-presentation/assets/nihss/reading-sentences-ptbr.png";
import {
  nihssPrintablePictures,
  nihssStimuli,
  type StimulusType,
} from "@pluma/medcalc-presentation/instruments/nihss-stimuli";
import { Action, ClinicalVisibility, Message, Screen, Section } from "../../ui";
import { useTheme } from "../../theme";
import type { FieldNode } from "./form";

export function NihssStimuli() {
  const { colors } = useTheme();
  const [active, setActive] = useState<StimulusType | null>(null);
  const [zoom, setZoom] = useState(false);
  const [failed, setFailed] = useState(false);
  const width = useWindowDimensions().width;
  const visible = useContext(ClinicalVisibility);
  const close = () => setActive(null);
  const choose = (stimulus: StimulusType) => {
    setZoom(false);
    setFailed(false);
    setActive(stimulus);
  };
  const stimulus = active ? nihssStimuli[active] : undefined;
  const openPdf = (url: string) => {
    setFailed(false);
    void Linking.openURL(url).catch(() => setFailed(true));
  };
  return (
    <Section title="Estímulos do NIHSS">
      <Message>
        Abra um estímulo por vez. A pontuação permanece visível apenas no modo examinador.
      </Message>
      <Action secondary label="Descrição de cena" onPress={() => choose("scene")} />
      <Action secondary label="Nomeação de objetos" onPress={() => choose("objects")} />
      <Action secondary label="Cartão de leitura" onPress={() => choose("reading-card")} />
      {active && stimulus && (
        <Modal visible={visible} onRequestClose={close} presentationStyle="fullScreen">
          <SafeAreaProvider>
            <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
              <Screen title={stimulus.title}>
                <Action secondary label="Voltar ao examinador" onPress={close} />
                <Message>{stimulus.subtitle}</Message>
                {"url" in stimulus ? (
                  <>
                    <Message>Requer internet e abre no navegador do sistema.</Message>
                    <Action
                      secondary
                      label="Abrir estímulo no PDF oficial do NINDS"
                      onPress={() => openPdf(stimulus.url)}
                    />
                    <Message>
                      Se o PDF do NINDS estiver indisponível, use a folha da American Heart
                      Association. Mostre somente o painel da {stimulus.printablePanel}.
                    </Message>
                    <Action
                      secondary
                      label="Abrir folha da American Heart Association"
                      onPress={() => openPdf(nihssPrintablePictures)}
                    />
                  </>
                ) : (
                  <>
                    <Action
                      secondary
                      label={zoom ? "Reduzir imagem" : "Ampliar imagem"}
                      onPress={() => setZoom(!zoom)}
                    />
                    {!failed && (
                      <ScrollView horizontal>
                        <Image
                          source={readingCard}
                          accessibilityLabel={stimulus.alt}
                          accessible
                          resizeMode="contain"
                          style={{
                            width: (width - 36) * (zoom ? 1.8 : 1),
                            aspectRatio: stimulus.width / stimulus.height,
                            backgroundColor: "#ffffff",
                          }}
                          onError={() => setFailed(true)}
                        />
                      </ScrollView>
                    )}
                  </>
                )}
                {failed && (
                  <Message error>
                    Não foi possível exibir o estímulo. Não pontue este item apenas por esta tela.
                  </Message>
                )}
              </Screen>
            </SafeAreaView>
          </SafeAreaProvider>
        </Modal>
      )}
    </Section>
  );
}

const ballardRows: Readonly<Record<string, string>> = {
  posture: "posture",
  scarfSign: "scarf",
  heelToEar: "heel",
};
const ballardSheet = "https://www.ballardscore.com/ScoreSheet/ScoreSheet";

export function BallardStimuli({ root }: { root: FieldNode }) {
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState(false);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  if (root.kind !== "object") return null;
  const rows = root.fields.filter(
    ({ name, node }) => Object.hasOwn(ballardRows, name) && node.kind === "choice",
  );
  return (
    <Section title="Ilustrações do New Ballard">
      <Action
        secondary
        label={visible ? "Fechar ilustrações" : "Ver ilustrações externas"}
        onPress={() => {
          setVisible(!visible);
          setFailed(new Set());
        }}
      />
      {visible && (
        <>
          <Message>
            As ilustrações da autora carregam de ballardscore.com e precisam de internet.
          </Message>
          {rows.map(
            ({ name, node }) =>
              node.kind === "choice" && (
                <Section key={name} title={node.label}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                    {node.options.map(({ value, label }) => {
                      if (typeof value !== "number") return null;
                      const uri = `https://www.ballardscore.com/images/${ballardRows[name]}${value}.gif`;
                      return (
                        <View key={uri} style={{ width: 100, gap: 4 }}>
                          {failed.has(uri) ? (
                            <Message>Imagem indisponível.</Message>
                          ) : (
                            <Image
                              source={{ uri }}
                              resizeMode="contain"
                              style={{ width: 100, height: 70, backgroundColor: "#ffffff" }}
                              accessibilityLabel={label}
                              accessible
                              onError={() => setFailed((old) => new Set([...old, uri]))}
                            />
                          )}
                          <Message>{label}</Message>
                        </View>
                      );
                    })}
                  </View>
                </Section>
              ),
          )}
          <Action
            secondary
            label="Consultar a ficha ilustrada da autora"
            onPress={() => {
              void Linking.openURL(ballardSheet).catch(() => setError(true));
            }}
          />
          {error && <Message error>Não foi possível abrir a ficha ilustrada.</Message>}
        </>
      )}
    </Section>
  );
}
