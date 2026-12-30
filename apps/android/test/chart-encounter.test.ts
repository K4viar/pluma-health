import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  assertChartSnapshotCurrent,
  chartEncounterKey,
  requirePatientChartList,
  resolveChartEncounter,
} from "@pluma/client-runtime/chart-encounter";
import { manualFollowup } from "../../../quality/seed/fixtures/manual-followup";
import {
  androidChartConsultations,
  ChartEncounterForms,
} from "../src/screens/patients/chart-encounter";
import { createAndroidFixture, eventually } from "./hub-fixture";

test("Android chart: cached empty, failed and late lists do not build forms for the wrong homonym; reconnect replaces authority", async () => {
  const fixture = await createAndroidFixture();
  const { hub } = fixture;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const release = Promise.withResolvers<void>();
  try {
    await fixture.login();
    const { patient: a } = await hub.patients.createPatient({
      ...manualFollowup.patient,
      documentId: "75383100296",
    });
    const { patient: b } = await hub.patients.createPatient({
      ...manualFollowup.patient,
      documentId: "75383100377",
    });
    const { consultation } = await hub.consultations.startConsultation({
      patientId: a.id,
      appointmentId: null,
    });
    expect(() => requirePatientChartList(b.id, { consultations: [consultation] })).toThrow(
      "não pertence",
    );
    const epoch = hub.http.accessEpoch();
    const first = androidChartConsultations(hub, a.id, epoch);
    const second = androidChartConsultations(hub, b.id, epoch);
    client.setQueryData(first.queryKey, { consultations: [] });
    let selected = a.id;
    let resolvedA = false;
    const observer = new QueryObserver(client, {
      ...first,
      queryFn: async () => {
        await release.promise;
        const result = await first.queryFn();
        resolvedA = true;
        return result;
      },
    });
    const unsubscribe = observer.subscribe(() => {});
    const renders: string[] = [];
    const render = () => {
      const context = resolveChartEncounter(
        selected,
        hub.http.accessEpoch(),
        observer.getCurrentResult(),
      );
      return ChartEncounterForms({
        context,
        children: (input) => {
          renders.push(chartEncounterKey(input));
          return null;
        },
      });
    };
    expect(render()).toBeNull();
    selected = b.id;
    observer.setOptions({ ...second, queryFn: () => Promise.reject(new Error("offline")) });
    await eventually(() => expect(observer.getCurrentResult().isError).toBe(true));
    expect(render()).toBeNull();
    release.resolve();
    await eventually(() => expect(resolvedA).toBe(true));
    expect(render()).toBeNull();
    expect(renders).toEqual([]);
    observer.setOptions(second);
    await observer.refetch();
    const outside = resolveChartEncounter(selected, epoch, observer.getCurrentResult());
    expect(outside).toMatchObject({ kind: "outside", patientId: b.id });
    expect(render()).not.toBeNull();
    selected = a.id;
    observer.setOptions(first);
    await observer.refetch();
    const active = resolveChartEncounter(selected, epoch, observer.getCurrentResult());
    if (active.kind !== "active") throw new Error("atendimento verificado era esperado");
    expect(active.encounter.id).toBe(consultation.id);
    expect(render()).not.toBeNull();
    const read = () =>
      client.getQueryState<Awaited<ReturnType<typeof first.queryFn>>>(first.queryKey);
    const verify = () => assertChartSnapshotCurrent(active, a.id, hub.http.accessEpoch(), read());
    verify();
    const { consultation: revision } = await hub.consultations.updateConsultation(consultation.id, {
      title: "Revisão de teste",
      expectedUpdatedAt: consultation.updatedAt,
    });
    await observer.refetch();
    const refreshed = resolveChartEncounter(a.id, epoch, observer.getCurrentResult());
    if (refreshed.kind !== "active") throw new Error("atendimento atualizado era esperado");
    expect(refreshed.revision).toBe(revision.updatedAt);
    expect(chartEncounterKey(active)).toBe(chartEncounterKey(refreshed));
    expect(verify).toThrow("contexto do atendimento mudou");
    const reopened = () =>
      assertChartSnapshotCurrent(refreshed, a.id, hub.http.accessEpoch(), read());
    reopened();
    hub.invalidate();
    expect(reopened).toThrow("contexto do atendimento mudou");
    unsubscribe();
  } finally {
    release.resolve();
    client.clear();
    await fixture.close();
  }
}, 30000);
