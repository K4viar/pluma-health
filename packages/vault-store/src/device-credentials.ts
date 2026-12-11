import type { Database } from "bun:sqlite";
import { canonicalBytes, open, parseEnvelope, seal } from "@pluma/vault-crypto";
import type { EncryptedEnvelope } from "@pluma/vault-crypto";
import { Schema } from "effect";
import { VaultError, decodeCanonical } from "./format";

export type DeviceCredentialKind = "api-key" | "mcp-header" | "pairing";
type DeviceRecordKind = DeviceCredentialKind | "audio-review-telemetry/v1";

type NonceCheck = (purpose: string, envelope: EncryptedEnvelope) => void;
type DeviceRow = { deviceId: string; token: Buffer; record: Uint8Array };
const purpose = "device-credentials/v1";
const localValue = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024));

export class DeviceLocalRecords {
  constructor(
    private readonly sqlite: Database,
    private readonly vaultId: string,
    private readonly withKey: <T>(work: (key: Buffer) => T) => T,
    private readonly lookup: (binding: string) => Buffer,
    private readonly register: NonceCheck,
    private readonly require: NonceCheck,
  ) {}

  private token(deviceId: string, kind: DeviceRecordKind, id: string) {
    return this.lookup(JSON.stringify([deviceId, kind, id]));
  }

  private context(deviceId: string, token: Buffer) {
    return { purpose, vaultId: this.vaultId, deviceId, token: token.toString("base64url") };
  }

  private readRow(key: Buffer, row: DeviceRow): string {
    const envelope = parseEnvelope(decodeCanonical(Schema.Unknown, row.record));
    this.require(purpose, envelope);
    const value = open(key, envelope, this.context(row.deviceId, Buffer.from(row.token)));
    try {
      return decodeCanonical(localValue, value);
    } finally {
      value.fill(0);
    }
  }

  read(deviceId: string, kind: DeviceRecordKind, id: string): string | null {
    return this.withKey((key) => {
      const token = this.token(deviceId, kind, id);
      const row = this.sqlite
        .query<DeviceRow, [string, Buffer]>(
          "SELECT device_id AS deviceId,token,record FROM local_credentials WHERE device_id=? AND token=?",
        )
        .get(deviceId, token);
      return row ? this.readRow(key, row) : null;
    });
  }

  replace(deviceId: string, kind: DeviceRecordKind, id: string, value: string | null): void {
    this.withKey((key) => {
      const token = this.token(deviceId, kind, id);
      if (value === null) {
        this.sqlite
          .query("DELETE FROM local_credentials WHERE device_id=? AND token=?")
          .run(deviceId, token);
        return;
      }
      if (!Schema.is(localValue)(value)) throw new VaultError("input");
      const bytes = canonicalBytes(value);
      try {
        const envelope = seal(key, bytes, this.context(deviceId, token));
        this.register(purpose, envelope);
        this.sqlite
          .query(
            "INSERT INTO local_credentials(device_id,token,record) VALUES (?,?,?) ON CONFLICT(device_id,token) DO UPDATE SET record=excluded.record",
          )
          .run(deviceId, token, canonicalBytes(envelope));
      } finally {
        bytes.fill(0);
      }
    });
  }

  verify(): void {
    this.withKey((key) => {
      for (const row of this.sqlite
        .query<DeviceRow, []>("SELECT device_id AS deviceId,token,record FROM local_credentials")
        .iterate())
        this.readRow(key, row);
    });
  }
}
