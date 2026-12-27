import type { PublicInstrumentDoc } from "../registry/documentationTypes";
import type { SimpleResultTone } from "../shared/clinical/simpleCalculator";

export type ClinicalEngineRuntime = "lean-native";

export type ClinicalVerificationStatus = "compiled-only" | "partially-verified" | "domain-verified";

export interface ClinicalVerificationReport {
  status: ClinicalVerificationStatus;
  provenProperties: string[];
  unverifiedScope: string[];
}

export type EvidenceKind =
  "formula" | "domain" | "classification" | "recommendation" | "implementation";

/** Source review and formal proof are separate; none of these states certifies clinical validity. */
export type EvidenceSupport =
  "source-verified" | "repository-documented" | "unverified" | "project-decision";

export interface EvidenceSource {
  id: string;
  citation: string;
  url: string;
  version: string;
  artifact?: { path: string; sha256: string };
}

export interface EvidenceClaim {
  id: string;
  kind: EvidenceKind;
  statement: string;
  sources: { sourceId: string; locator: string }[];
  declarations: string[];
  theorems: string[];
  support: EvidenceSupport;
  notes: string;
}

export interface ScientificEvidence {
  sources: EvidenceSource[];
  claims: EvidenceClaim[];
  publicDocs?: PublicInstrumentDoc[];
}

export interface ClinicalEvaluateOptions {
  signal?: AbortSignal | undefined;
  expectedClinicalVersion?: string | undefined;
  expectedEngineVersion?: string | undefined;
}

export interface LeanEngineOkEnvelope<TResult> {
  ok: true;
  calculatorId: string;
  clinicalVersion: string;
  engineVersion: string;
  engineRuntime: ClinicalEngineRuntime;
  verification: ClinicalVerificationReport;
  value: TResult;
}

export interface LeanEngineErrorEnvelope {
  ok: false;
  calculatorId: string;
  clinicalVersion: string;
  engineVersion: string;
  engineRuntime: ClinicalEngineRuntime;
  code: string;
  reason: string;
  fieldErrors?: Record<string, string>;
}

export type LeanEngineEnvelope<TResult> = LeanEngineOkEnvelope<TResult> | LeanEngineErrorEnvelope;

export interface LeanScoreBand {
  key: string;
  label: string;
  shortLabel?: string;
  min: number;
  max: number;
  tone: SimpleResultTone;
}

export interface LeanCalculatorCatalogEntry {
  id: string;
  name: string;
  category: string;
  description: string;
  clinicalVersion: string;
  engineVersion: string;
  verification: ClinicalVerificationReport;
  evidence?: ScientificEvidence;
  references: string[];
  inputSchema: Record<string, unknown>;
  resultSchema: Record<string, unknown>;
  scoreBands?: LeanScoreBand[];
}

export interface LeanCatalogResponse {
  engineVersion: string;
  count: number;
  calculators: LeanCalculatorCatalogEntry[];
}

export interface LeanEngineInfo {
  engineVersion: string;
  calculatorsCount: number;
  engineRuntime: ClinicalEngineRuntime;
}

export interface ClinicalEngineAdapter {
  readonly runtime: ClinicalEngineRuntime;
  preload(options?: ClinicalEvaluateOptions): Promise<void>;
  evaluate(
    calculatorId: string,
    input: unknown,
    options?: ClinicalEvaluateOptions,
  ): Promise<unknown>;
  getCalculatorSpec(calculatorId: string): Promise<unknown>;
  dispose?(): Promise<void> | void;
}

export interface NativeClinicalEngineAdapter extends ClinicalEngineAdapter {
  readonly runtime: "lean-native";
  evaluateJson(
    calculatorId: string,
    inputJson: string,
    options?: ClinicalEvaluateOptions,
  ): Promise<unknown>;
  getCatalog(): Promise<unknown>;
  getEngineInfo(options?: ClinicalEvaluateOptions): Promise<unknown>;
}
