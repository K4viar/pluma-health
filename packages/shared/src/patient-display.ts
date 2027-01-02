import { localCalendarDay, parseClinicDateTime, shiftCalendarDays } from "./agenda-calendar";
export function formatDate(value: string): string {
  const [date] = value.split("T");
  const parts = date?.split("-");
  return parts?.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : value;
}

const shortDateTimeFormatter = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
});

export function formatDateTime(value: string): string {
  return shortDateTimeFormatter.format(new Date(value));
}

const maskedCpfPattern = /^\*\*\*\.\d{3}\.\d{3}-\*\*$/u;

export function isMaskedCpf(value: string): boolean {
  return maskedCpfPattern.test(value.trim());
}

export function maskCpf(value: string): string {
  const trimmed = value.trim();
  if (maskedCpfPattern.test(trimmed)) return trimmed;
  const digits = trimmed.replace(/\D/gu, "");
  if (digits.length !== 11) return "***.***.***-**";
  return `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**`;
}

export function formatCpf(value: string): string {
  if (isMaskedCpf(value)) return value.trim();
  const digits = value.replace(/\D/gu, "").slice(0, 11);
  return digits
    .replace(/^(\d{3})(\d)/u, "$1.$2")
    .replace(/^(\d{3})\.(\d{3})(\d)/u, "$1.$2.$3")
    .replace(/^(\d{3})\.(\d{3})\.(\d{3})(\d)/u, "$1.$2.$3-$4");
}

export function formatEncounterIdentity(item: {
  readonly patientBirthDate?: string | null | undefined;
  readonly patientDocumentId?: string | null | undefined;
}): string {
  const parts: string[] = [];
  if (item.patientBirthDate) parts.push(`Nasc. ${formatDate(item.patientBirthDate)}`);
  if (item.patientDocumentId) parts.push(`CPF ${formatCpf(item.patientDocumentId)}`);
  return parts.join(" · ");
}

export function formatAge(dateOfBirth: string): number {
  const birth = new Date(`${dateOfBirth}T00:00:00`);
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const hadBirthday =
    today.getMonth() > birth.getMonth() ||
    (today.getMonth() === birth.getMonth() && today.getDate() >= birth.getDate());
  if (!hadBirthday) {
    age -= 1;
  }
  return age;
}

export function nextReturnStartAt(): Date {
  const day = shiftCalendarDays(localCalendarDay(new Date()), 30);
  const start = parseClinicDateTime(day + "T09:00");
  if (!start) throw new Error("Horário de retorno inválido no fuso da clínica.");
  return start;
}

// Keep badge lists for the visible directory page, not every patient in the clinic.
export function pagePatientGroups<G extends { readonly patientIds: readonly string[] }>(
  patients: readonly { readonly id: string }[] | undefined,
  groups: readonly G[] | undefined,
): ReadonlyMap<string, readonly G[]> {
  const badges = new Map<string, G[]>();
  if (!patients?.length || !groups?.length) return badges;
  for (const { id } of patients) badges.set(id, []);
  for (const group of groups) {
    let matched = 0;
    for (const id of group.patientIds) {
      const bucket = badges.get(id);
      if (!bucket || bucket.at(-1) === group) continue;
      bucket.push(group);
      if (++matched === badges.size) break;
    }
  }
  return badges;
}
