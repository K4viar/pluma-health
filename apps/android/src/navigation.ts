import type { UserSession } from "@pluma/contracts/auth";
import type { Hub } from "./hub";

export type Route =
  | {
      name: "home" | "alerts" | "encounters" | "library" | "audit" | "calculators" | "microphone";
    }
  | { name: "pending"; tab?: "pending" | "returns" }
  | { name: "settings"; section?: "schedule" | "ai" }
  | { name: "agenda"; startNew?: boolean }
  | { name: "patients"; startNew?: boolean }
  | { name: "assistant"; promptId?: string; patientId?: string; encounterId?: string }
  | {
      name: "chart";
      patientId: string;
      encounterId?: string;
      initialTab?: "summary" | "consultation" | "prescriptions";
    }
  | { name: "capture"; encounterId: string; patientId: string }
  | {
      name: "print";
      kind: "prescription" | "examRequest" | "certificate" | "chartSummary";
      id: string;
    }
  | { name: "calculator"; calculatorId: string };

export interface ScreenProps {
  hub: Hub;
  user: UserSession;
  open: (route: Route) => void;
  back: () => void;
}
