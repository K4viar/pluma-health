import type { VoiceCapture } from "@pluma/client-runtime";
import type { EncounterRealtimeClient } from "@pluma/client-runtime/realtime";
import type { ActiveEncounterDeviceKind } from "@pluma/contracts/realtime/encounter-api";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { clinicalApi, queryKeys } from "./api";

const fallbackTabClientId = `tab:${crypto.randomUUID()}`;

export function getBrowserDeviceKind(): ActiveEncounterDeviceKind {
  if (typeof window === "undefined") return "desktop";
  const narrow = window.matchMedia?.("(max-width: 767px)").matches ?? false;
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile/iu.test(navigator.userAgent);
  return narrow || mobileUa ? "mobile" : "desktop";
}

export function formatRecordingDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const remainder = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

export function useSyncedElapsedSeconds(
  startedAt: string | null | undefined,
  active: boolean,
): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !startedAt) return undefined;
    const sync = () => setNow(Date.now());
    sync();
    const timer = window.setInterval(sync, 1000);
    return () => window.clearInterval(timer);
  }, [active, startedAt]);
  if (!active || !startedAt) return 0;
  const parsed = Date.parse(startedAt);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor((now - parsed) / 1000));
}

export function useActiveEncounterQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.activeEncounter,
    queryFn: () => clinicalApi.getActiveEncounter(),
    enabled,
    staleTime: 5_000,
    refetchOnWindowFocus: true,
  });
}

export function useReportActiveEncounter(
  encounterId: string | null,
  roomClientId: number | null,
  enabled: boolean,
) {
  useEffect(() => {
    if (!enabled || !encounterId) return undefined;
    const clientId = roomClientId !== null ? `room:${roomClientId}` : fallbackTabClientId;
    let active = true;
    const announce = () => {
      if (!active) return;
      void clinicalApi
        .setActiveEncounter({
          encounterId,
          deviceKind: getBrowserDeviceKind(),
          clientId,
        })
        .catch(() => undefined);
    };
    announce();
    const onVisibility = () => {
      if (document.visibilityState === "visible") announce();
    };
    window.addEventListener("focus", announce);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.removeEventListener("focus", announce);
      document.removeEventListener("visibilitychange", onVisibility);
      void clinicalApi.clearActiveEncounter({ encounterId, clientId }).catch(() => undefined);
    };
  }, [encounterId, roomClientId, enabled]);
}

export function useRemoteMicStopHandler(
  client: EncounterRealtimeClient | undefined,
  capture: VoiceCapture | undefined,
) {
  useEffect(() => {
    if (!client || !capture) return undefined;
    return client.onMicCommand((command) => {
      if (command.action === "stop") void capture.stop();
    });
  }, [client, capture]);
}
