import { mock } from "bun:test";

export const snapshotSelectors = new Map<
  string,
  (artifact: string | null, deadline: number) => Promise<string | null>
>();
export const patientFilePicker = {
  choose: async (): Promise<unknown> => null,
  save: async (): Promise<boolean | null> => null,
};

void mock.module("react-native", () => ({
  NativeModules: {
    PlumaPatientFiles: {
      chooseInput: () => patientFilePicker.choose(),
      chooseKnowledgeInput: () => patientFilePicker.choose(),
      saveOutput: () => patientFilePicker.save(),
      cancel: () => undefined,
    },
    PlumaHubPlatform: {
      cookieEpoch: () => 0,
      newRequestId: () => crypto.randomUUID(),
    },
    PlumaSnapshotFiles: {
      choose: (origin: string, artifact: string | null, deadline: number) =>
        snapshotSelectors.get(origin)?.(artifact, deadline),
      cancelTransfers: () => true,
    },
  },
}));
