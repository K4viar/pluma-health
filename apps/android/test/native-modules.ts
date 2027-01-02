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

const deviceListeners = new Map<string, Set<(payload: unknown) => void>>();

export const mockDeviceEventEmitter = {
  addListener(event: string, listener: (payload: unknown) => void) {
    let set = deviceListeners.get(event);
    if (!set) {
      set = new Set();
      deviceListeners.set(event, set);
    }
    set.add(listener);
    return {
      remove() {
        set.delete(listener);
      },
    };
  },
  emit(event: string, payload: unknown) {
    const listeners = deviceListeners.get(event);
    if (!listeners) return;
    for (const listener of Array.from(listeners)) {
      listener(payload);
    }
  },
};

export const capturePrintMock: {
  startCapture: (token: string) => Promise<void>;
  stopAudio: (token: string) => void;
  stopCapture: (token?: string | null) => void;
  print: (title: string, text: string) => Promise<void>;
  cancelPrint: () => void;
} = {
  startCapture: async () => undefined,
  stopAudio: () => undefined,
  stopCapture: () => undefined,
  print: async () => undefined,
  cancelPrint: () => undefined,
};

void mock.module("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
  DeviceEventEmitter: mockDeviceEventEmitter,
  StyleSheet: {
    create: <T extends Record<string, unknown>>(styles: T) => styles,
  },
  NativeModules: {
    PlumaCapturePrint: {
      startCapture: (token: string) => capturePrintMock.startCapture(token),
      stopAudio: (token: string) => capturePrintMock.stopAudio(token),
      stopCapture: (token?: string | null) => capturePrintMock.stopCapture(token),
      print: (title: string, text: string) => capturePrintMock.print(title, text),
      cancelPrint: () => capturePrintMock.cancelPrint(),
    },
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
      setConnection: () => true,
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
