import { mock } from "bun:test";

export const snapshotSelectors = new Map<
  string,
  (artifact: string | null, deadline: number) => Promise<string | null>
>();
type NativeSaveArguments = [
  fileName: string,
  mime: string,
  content: string,
  base64: boolean,
  openWhenSaved: boolean,
  deadline: number,
];
export const patientFilePicker: {
  choose: () => Promise<unknown>;
  save: (...args: NativeSaveArguments) => Promise<boolean | null>;
} = {
  choose: async (): Promise<unknown> => null,
  save: async (): Promise<boolean | null> => null,
};

void mock.module("react-native", () => ({
  NativeModules: {
    PlumaPatientFiles: {
      chooseInput: () => patientFilePicker.choose(),
      chooseKnowledgeInput: () => patientFilePicker.choose(),
      saveOutput: (...args: NativeSaveArguments) => patientFilePicker.save(...args),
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
