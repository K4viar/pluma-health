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
type NativeVerifiedSaveArguments = [string, string, string, string, number, boolean, number];
export const patientFilePicker: {
  choose: () => Promise<unknown>;
  save: (...args: NativeSaveArguments) => Promise<boolean | null>;
  saveVerified: (...args: NativeVerifiedSaveArguments) => Promise<boolean | null>;
  verify: (content: string, sha256: string, size: number, deadline: number) => Promise<boolean>;
} = {
  choose: async (): Promise<unknown> => null,
  save: async (): Promise<boolean | null> => null,
  saveVerified: async (): Promise<boolean | null> => null,
  verify: async (content, sha256, size) => {
    const bytes = Buffer.from(content, "base64");
    return (
      bytes.length === size && new Bun.CryptoHasher("sha256").update(bytes).digest("hex") === sha256
    );
  },
};

void mock.module("react-native", () => ({
  NativeModules: {
    PlumaPatientFiles: {
      chooseInput: () => patientFilePicker.choose(),
      chooseKnowledgeInput: () => patientFilePicker.choose(),
      saveOutput: (...args: NativeSaveArguments) => patientFilePicker.save(...args),
      saveVerifiedOutput: (...args: NativeVerifiedSaveArguments) =>
        patientFilePicker.saveVerified(...args),
      verifyOutput: (content: string, hash: string, size: number, deadline: number) =>
        patientFilePicker.verify(content, hash, size, deadline),
      cancel: () => undefined,
    },
    PlumaHubPlatform: {
      getOrigin: () => "",
      getEnvironmentId: () => "",
      getSavedRoutes: () => "",
      setConnection: () => undefined,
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
