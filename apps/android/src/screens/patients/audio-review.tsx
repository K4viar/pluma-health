import type {
  AcousticUncertainty,
  PendingReviewItem,
} from "@pluma/contracts/realtime/audio-stream";
import type { ResolveAcousticUncertaintyInput } from "@pluma/contracts/realtime/encounter-api";
import { useEffect, useRef, useState } from "react";
import { AppState, NativeModules } from "react-native";
import type { Hub } from "../../hub";
import { Action, ActionRow, Dialog, Field, Message } from "../../ui";
import { labelOf } from "../medcalc/form";

const player: { play(wav: string): Promise<void>; stop(): void } | null =
  NativeModules.PlumaReviewAudio;

export function reviewTargetLabel(path: string) {
  if (path.startsWith("fields.")) return labelOf(path.slice(7));
  if (path === "protocolId") return "Indicação da prescrição";
  const medication = /^medications\.(\d+)$/u.exec(path);
  return medication ? "Medicamento " + (Number(medication[1]) + 1) : path;
}

function waveBase64(wave: Uint8Array) {
  let data = "";
  for (let start = 0; start < wave.length; start += 8192)
    data += String.fromCharCode(...wave.subarray(start, start + 8192));
  return btoa(data);
}

async function playClip(hub: Hub, encounterId: string, pointId: string, signal: AbortSignal) {
  if (!player) throw new Error("O reprodutor de áudio não está disponível nesta instalação.");
  const wave = new Uint8Array(
    await hub.clinical.getAcousticUncertaintyAudio(encounterId, pointId, signal),
  );
  try {
    if (!signal.aborted && AppState.currentState === "active") await player.play(waveBase64(wave));
  } finally {
    wave.fill(0);
  }
}

export function AudioReviewDialog({
  hub,
  encounterId,
  point,
  targets,
  index,
  total,
  move,
  close,
  resolve,
  busy,
}: {
  hub: Hub;
  encounterId: string;
  point: AcousticUncertainty;
  targets: readonly PendingReviewItem[];
  index: number;
  total: number;
  move: (offset: number) => void;
  close: () => void;
  resolve: (input: ResolveAcousticUncertaintyInput) => void;
  busy: boolean;
}) {
  const [opened] = useState(() => performance.now());
  const [edit, setEdit] = useState<string>();
  const [audioError, setAudioError] = useState("");
  const [played, setPlayed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const stop = () => {
      request.current?.abort();
      request.current = null;
      player?.stop();
    };
    const off = hub.registerPrivateState(stop);
    const app = AppState.addEventListener("change", (phase) => {
      if (phase !== "active") {
        stop();
        setPlaying(false);
      }
    });
    return () => {
      off();
      app.remove();
      stop();
    };
  }, [hub]);
  const play = async () => {
    request.current?.abort();
    player?.stop();
    const controller = new AbortController();
    request.current = controller;
    setAudioError("");
    setPlaying(true);
    try {
      await playClip(hub, encounterId, point.id, controller.signal);
      if (!controller.signal.aborted) setPlayed(true);
    } catch (error) {
      if (!controller.signal.aborted)
        setAudioError(
          error instanceof Error ? error.message : "Não foi possível reproduzir o trecho.",
        );
    }
    if (request.current === controller) setPlaying(false);
  };
  const elapsed = () => Math.max(0, Math.round(performance.now() - opened));
  return (
    <Dialog
      title={`Ponto ${index + 1} de ${total}`}
      onClose={close}
      subtitle={targets.map((item) => reviewTargetLabel(item.targetPath)).join(" · ")}
    >
      <Message strong>Trecho transcrito</Message>
      <Message muted>
        Transcrição automática com dúvida acústica. Confira o trecho antes de confirmar.
      </Message>
      <Message>{point.surfaceText || "Possível omissão no áudio"}</Message>
      {targets[0] && <Message muted>{targets[0].reason}</Message>}
      <Action
        label={played || playing ? "Reouvir trecho" : "Ouvir trecho"}
        onPress={() => void play()}
        secondary
      />
      {audioError && <Message error>{audioError}</Message>}
      <Action
        label="Confirmar original"
        disabled={busy}
        onPress={() => resolve({ status: "confirmed_original", reviewTimeMs: elapsed() })}
      />
      {!!point.alternatives.length && <Message strong>Alternativa detectada no áudio</Message>}
      {point.alternatives.map((alt) => (
        <Action
          key={alt.text}
          label={alt.text ? `Trocar por “${alt.text}”` : "Retirar o trecho"}
          secondary
          disabled={busy}
          onPress={() =>
            resolve({
              status: "replaced_with_alternative",
              chosenText: alt.text,
              reviewTimeMs: elapsed(),
            })
          }
        />
      ))}
      {edit === undefined ? (
        <Action
          label="Editar manualmente"
          secondary
          disabled={busy}
          onPress={() => setEdit(point.surfaceText)}
        />
      ) : (
        <>
          <Field
            label="Texto corrigido"
            value={edit}
            editable={!busy}
            multiline
            maxLength={8000}
            onChangeText={setEdit}
          />
          <Action
            label="Salvar edição"
            disabled={busy}
            onPress={() =>
              resolve({ status: "edited_manual", chosenText: edit.trim(), reviewTimeMs: elapsed() })
            }
          />
        </>
      )}
      <Action
        label="Ignorar ponto de áudio"
        secondary
        disabled={busy}
        onPress={() => resolve({ status: "dismissed", reviewTimeMs: elapsed() })}
      />
      {total > 1 && (
        <ActionRow spread>
          <Action
            size="sm"
            label="Ponto anterior"
            secondary
            disabled={busy}
            onPress={() => move(-1)}
          />
          <Action
            size="sm"
            label="Próximo ponto"
            secondary
            disabled={busy}
            onPress={() => move(1)}
          />
        </ActionRow>
      )}
    </Dialog>
  );
}
