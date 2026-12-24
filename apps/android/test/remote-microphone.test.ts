import { expect, test } from "bun:test";
import { DateTimeString } from "@pluma/contracts/schema";
import {
  createEncounterRealtimeClient,
  summarizeEncounterPeers,
} from "@pluma/client-runtime/realtime";
import type { RoomPresence } from "@pluma/client-runtime/realtime";
import { createAndroidFixture, eventually } from "./hub-fixture";

await import("./native-modules");

test("Android hub syncs active encounter focus and bidirectional remote microphone commands with desktop", async () => {
  const fixture = await createAndroidFixture();
  try {
    await fixture.login();
    const patient = await fixture.api.patient("52998224725");
    const { consultation } = await fixture.hub.consultations.startConsultation({
      aiPreference: "informed",
      patientId: patient.id,
      appointmentId: null,
    });

    const focusEvents: Array<{ encounterId: string | null; sourceDevice: string | null }> = [];
    let providerChanges = 0;
    const unsubscribeFocus = fixture.hub.observeChanges((event) => {
      if (event.type === "ai.settings.changed") providerChanges++;
      if (event.type === "encounter.focus.changed")
        focusEvents.push({ encounterId: event.encounterId, sourceDevice: event.sourceDevice });
    });

    fixture.hub.notifyChange({
      type: "encounter.focus.changed",
      encounterId: consultation.id,
      patientId: patient.id,
      sourceDevice: "desktop",
    });
    expect(focusEvents).toEqual([{ encounterId: consultation.id, sourceDevice: "desktop" }]);
    fixture.hub.notifyChange({ type: "ai.settings.changed" });
    unsubscribeFocus();
    fixture.hub.notifyChange({ type: "ai.settings.changed" });
    expect(providerChanges).toBe(1);

    const setDesktop = await fixture.hub.clinical.setActiveEncounter({
      encounterId: consultation.id,
      deviceKind: "desktop",
      clientId: "desktop-test-1",
    });
    expect(setDesktop.focused?.encounterId).toBe(consultation.id);
    expect(setDesktop.focused?.patientName).toBe(patient.fullName);
    expect(setDesktop.focused?.sourceDevice).toBe("desktop");

    const desktopRoom = createEncounterRealtimeClient({
      baseUrl: fixture.hub.origin,
      encounterId: consultation.id,
      deviceKind: "desktop",
      clientRole: "workspace",
      http: fixture.hub.http,
      createWebSocket: fixture.openSocket,
    });
    const androidMic = createEncounterRealtimeClient({
      baseUrl: fixture.hub.origin,
      encounterId: consultation.id,
      deviceKind: "mobile",
      clientRole: "microphone",
      http: fixture.hub.http,
      createWebSocket: fixture.openSocket,
    });

    const desktopPeers = new Map<number, RoomPresence>();
    const summary = () =>
      summarizeEncounterPeers([...desktopPeers.values()], desktopRoom.doc.clientID);
    const receivedCommands: string[] = [];
    desktopRoom.onPresence((peer) => {
      if (peer.status === "disconnected") desktopPeers.delete(peer.clientId);
      else desktopPeers.set(peer.clientId, peer);
    });
    androidMic.onMicCommand((command) => {
      receivedCommands.push(`${command.action}:${command.fromDeviceKind}`);
    });

    try {
      desktopRoom.connect();
      androidMic.connect();

      await eventually(() => {
        expect(desktopRoom.getConnectionState()).toBe("connected");
        expect(androidMic.getConnectionState()).toBe("connected");
        expect(summary().remoteMicrophones).toHaveLength(1);
        expect(summary().remoteMicrophones[0]?.clientRole).toBe("microphone");
        expect(summary().peers).toHaveLength(1);
      });

      desktopRoom.sendMicCommand("start", androidMic.doc.clientID);
      await eventually(() => {
        expect(receivedCommands).toEqual(["start:desktop"]);
      });

      const startedAt = DateTimeString.make(new Date().toISOString());
      androidMic.updatePresence({
        isRecordingAudio: true,
        recordingPhase: "recording",
        recordingStartedAt: startedAt,
      });
      await eventually(() => {
        expect(summary().recording).toBe(true);
        expect(summary().canStopRemote).toBe(true);
        expect(summary().remoteRecorder?.recordingPhase).toBe("recording");
        expect(summary().remoteRecorder?.recordingStartedAt).toBe(startedAt);
      });

      desktopRoom.sendMicCommand("stop", androidMic.doc.clientID);
      await eventually(() => {
        expect(receivedCommands).toEqual(["start:desktop", "stop:desktop"]);
      });
    } finally {
      androidMic.dispose();
      desktopRoom.dispose();
    }

    const cleared = await fixture.hub.clinical.clearActiveEncounter({
      encounterId: consultation.id,
      clientId: "desktop-test-1",
    });
    expect(cleared.focused).toBeNull();
  } finally {
    await fixture.close();
  }
});
