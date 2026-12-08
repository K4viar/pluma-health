import { createHmac } from "node:crypto";
export type RelayLimits = {
  dailyGlobal: number;
  dailyInstallation: number;
  dailyRequests: number;
  requestsPerAddress: number;
  monthlyProduct: number;
  monthlyAi: number;
};
export const defaultRelayLimits: RelayLimits = {
  dailyGlobal: 10_000,
  dailyInstallation: 1_000,
  dailyRequests: 20_000,
  requestsPerAddress: 1_000,
  monthlyProduct: 300_000,
  monthlyAi: 80_000,
};

export function periods(now: number) {
  const date = new Date(now);
  const day = date.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  return {
    day,
    month,
    dayEnd: Date.parse(day) + 86400000,
    monthEnd: Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1),
  };
}

export type RelayQuota = {
  request(address: string, now: number): boolean | Promise<boolean>;
  events(install: string, ai: boolean, amount: number, now: number): boolean | Promise<boolean>;
};
export type Reservation = {
  period: string;
  scope: string;
  subject: string;
  limit: number;
  amount: number;
  expires: number;
};
export function quotaOperations<T extends boolean | Promise<boolean>>(
  key: string,
  limits: RelayLimits,
  reserve: (rows: Reservation[], now: number) => T,
) {
  function hash(period: string, scope: string, subject: string) {
    return createHmac("sha256", key)
      .update(period + "\0" + scope + "\0" + subject)
      .digest("hex");
  }
  return {
    request(address: string, now: number) {
      const { day, dayEnd } = periods(now);
      return reserve(
        [
          {
            period: day,
            scope: "requests",
            subject: "*",
            limit: limits.dailyRequests,
            amount: 1,
            expires: dayEnd,
          },
          {
            period: day,
            scope: "address",
            subject: hash(day, "address", address),
            limit: limits.requestsPerAddress,
            amount: 1,
            expires: dayEnd,
          },
        ],
        now,
      );
    },
    events(install: string, ai: boolean, amount: number, now: number) {
      const { day, month, dayEnd, monthEnd } = periods(now);
      return reserve(
        [
          {
            period: day,
            scope: "events",
            subject: "*",
            limit: limits.dailyGlobal,
            amount,
            expires: dayEnd,
          },
          {
            period: day,
            scope: "installation",
            subject: hash(day, "installation", install),
            limit: limits.dailyInstallation,
            amount,
            expires: dayEnd,
          },
          {
            period: month,
            scope: ai ? "ai" : "product",
            subject: "*",
            limit: ai ? limits.monthlyAi : limits.monthlyProduct,
            amount,
            expires: monthEnd,
          },
        ],
        now,
      );
    },
  };
}
