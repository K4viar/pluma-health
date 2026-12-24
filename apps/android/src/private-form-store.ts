import type { ClinicalFormDraft, ClinicalFormDraftType } from "@pluma/contracts/consultation";
import { stableJsonStringify } from "@pluma/shared/json";

export type FormPayload = ClinicalFormDraft["payload"];
type Target = {
  patientId: string;
  consultationId: string | null;
  authorUserId: string;
  accessEpoch: number;
  formType: ClinicalFormDraftType;
};
type Scope = Omit<Target, "formType">;
type Response = { draft: ClinicalFormDraft | null };
type DraftApi = {
  getClinicalFormDraft(id: string, type: ClinicalFormDraftType): Promise<Response>;
  saveClinicalFormDraft(
    id: string,
    type: ClinicalFormDraftType,
    input: { expectedRevision: string | null; payload: FormPayload },
  ): Promise<Response>;
  deleteClinicalFormDraft(
    id: string,
    type: ClinicalFormDraftType,
    revision: string | null,
  ): Promise<unknown>;
};
type Phase = "loading" | "ready" | "pending" | "saving" | "error" | "conflict" | "expired";
type Snapshot = { phase: Phase; payload: FormPayload | null; error: string | null };
const same = (a: FormPayload | null, b: FormPayload | null) =>
  stableJsonStringify(a) === stableJsonStringify(b);

/** One actor/epoch/encounter/form. Only the authenticated host persists its payload. */
export class PrivateForm {
  private state: Snapshot;
  private revision: string | null = null;
  private saved: FormPayload | null = null;
  private loaded: boolean;
  private alive = true;
  private queued: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();
  constructor(
    private readonly target: Target,
    private readonly api: DraftApi,
    private readonly epoch: () => number | null,
  ) {
    this.loaded = !target.consultationId;
    this.state = { phase: this.loaded ? "ready" : "loading", payload: null, error: null };
  }
  snapshot = () => this.state;
  confirmedRevision = () => this.revision;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private notify(phase: Phase, payload = this.state.payload, error: string | null = null) {
    this.state = { phase, payload, error };
    for (const listener of this.listeners) listener();
  }
  private assertCurrent() {
    if (!this.alive || this.epoch() !== this.target.accessEpoch)
      throw new Error("O contexto de acesso mudou.");
  }
  private verify(draft: ClinicalFormDraft | null) {
    this.assertCurrent();
    if (
      draft &&
      (draft.authorUserId !== this.target.authorUserId ||
        draft.patientId !== this.target.patientId ||
        draft.consultationId !== this.target.consultationId ||
        draft.formType !== this.target.formType)
    )
      throw new Error("O rascunho retornado não pertence a este contexto.");
  }
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queued.then(async () => {
      this.assertCurrent();
      try {
        return await work();
      } catch (cause) {
        if (this.alive && this.state.phase !== "conflict")
          this.notify(
            "error",
            this.state.payload,
            cause instanceof Error ? cause.message : "Não foi possível confirmar a gravação.",
          );
        throw cause;
      }
    });
    this.queued = next.catch(() => undefined);
    return next;
  }
  hasUnconfirmed() {
    return this.alive && !same(this.state.payload, this.saved);
  }
  hasUnconfirmedOutside(scope: Scope) {
    return (
      this.target.accessEpoch === scope.accessEpoch &&
      this.target.authorUserId === scope.authorUserId &&
      this.target.patientId === scope.patientId &&
      this.target.consultationId !== scope.consultationId &&
      this.hasUnconfirmed()
    );
  }
  async synchronize(discardLocal = false, isCurrent: () => boolean = () => true) {
    const { consultationId, formType } = this.target;
    if (!consultationId) return;
    await this.enqueue(async () => {
      if (!isCurrent()) return;
      const { draft } = await this.api.getClinicalFormDraft(consultationId, formType);
      this.verify(draft);
      if (!isCurrent()) return;
      const remote = draft?.payload ?? null;
      const revision = draft?.revision ?? null;
      const dirty = this.hasUnconfirmed();
      if (
        !discardLocal &&
        dirty &&
        !same(remote, this.state.payload) &&
        this.revision !== revision
      ) {
        this.notify(
          "conflict",
          this.state.payload,
          "O rascunho mudou em outra sessão. Sua edição não foi enviada.",
        );
        return;
      }
      this.loaded = true;
      this.saved = remote;
      this.revision = revision;
      this.notify(
        dirty && !discardLocal && !same(remote, this.state.payload) ? "pending" : "ready",
        dirty && !discardLocal ? this.state.payload : remote,
      );
      if (this.state.phase === "pending") this.schedule();
    });
  }
  private schedule() {
    clearTimeout(this.timer);
    if (!this.target.consultationId) return;
    this.timer = setTimeout(() => {
      void this.flush().catch(() => undefined);
    }, 400);
  }
  edit(payload: FormPayload) {
    this.assertCurrent();
    if (!this.loaded || this.state.phase === "conflict")
      throw new Error("Revise o rascunho antes de editar.");
    this.notify("pending", payload);
    this.schedule();
  }
  flush() {
    clearTimeout(this.timer);
    return this.enqueue(async () => {
      const { consultationId, formType } = this.target;
      if (!this.loaded || this.state.phase === "conflict")
        throw new Error("O rascunho não está pronto para gravação.");
      if (!consultationId) return undefined;
      const captured = this.state.payload;
      if (!captured || same(captured, this.saved)) return this.revision;
      this.notify("saving");
      const { draft } = await this.api.saveClinicalFormDraft(consultationId, formType, {
        expectedRevision: this.revision,
        payload: captured,
      });
      this.verify(draft);
      if (!draft) throw new Error("O hub não confirmou o rascunho.");
      this.revision = draft.revision;
      this.saved = captured;
      const more = this.hasUnconfirmed();
      this.notify(more ? "pending" : "ready");
      if (more) this.schedule();
      return this.revision;
    });
  }
  discard(expected = this.state.payload) {
    clearTimeout(this.timer);
    return this.enqueue(async () => {
      if (!this.loaded || this.state.phase === "conflict" || !same(expected, this.state.payload))
        throw new Error("Revise a versão no cofre antes de descartar.");
      if (this.target.consultationId)
        await this.api.deleteClinicalFormDraft(
          this.target.consultationId,
          this.target.formType,
          this.revision,
        );
      this.assertCurrent();
      this.consumed(expected);
    });
  }
  consumed(expected: FormPayload | null) {
    this.assertCurrent();
    if (!same(this.state.payload, expected)) return;
    clearTimeout(this.timer);
    this.revision = null;
    this.saved = null;
    this.notify("ready", null);
  }
  expire() {
    this.alive = false;
    clearTimeout(this.timer);
    this.saved = null;
    this.revision = null;
    this.notify("expired", null);
  }
}

export function privateFormStore(api: DraftApi, epoch: () => number | null) {
  const entries = new Map<string, PrivateForm>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    form(scope: Target) {
      if (scope.accessEpoch !== epoch()) throw new Error("O contexto de acesso mudou.");
      const key = JSON.stringify([
        scope.accessEpoch,
        scope.authorUserId,
        scope.patientId,
        scope.consultationId,
        scope.formType,
      ]);
      let form = entries.get(key);
      if (!form) {
        form = new PrivateForm(scope, api, epoch);
        form.subscribe(changed);
        entries.set(key, form);
      }
      return form;
    },
    hasUnconfirmed: () => [...entries.values()].some((form) => form.hasUnconfirmed()),
    hasUnconfirmedOutside(scope: Scope) {
      if (scope.accessEpoch !== epoch()) return false;
      for (const form of entries.values()) {
        if (form.hasUnconfirmedOutside(scope)) return true;
      }
      return false;
    },
    clear(this: void) {
      for (const form of entries.values()) form.expire();
      entries.clear();
    },
  };
}
