// Synthetic inputs for one isolated vault. Distinct line markers reveal swaps even when names survive.
const medication = (medicationName: string, line: string) => ({
  medicationName,
  dosage: `dose-teste-${line}`,
  route: `via-teste-${line}`,
  frequency: `frequência-teste-${line}`,
  duration: `duração-teste-${line}`,
  quantity: `quantidade-teste-${line}`,
  instructions: `orientação-teste-${line}`,
});

export const manualFollowup = {
  patient: {
    fullName: "Paciente Horizonte Sintético",
    documentId: "88007300198",
    dateOfBirth: "1982-04-16",
    sexGender: "female",
    phone: "",
    email: "",
    address: "",
    notes: "",
  },
  consultation: {
    aiPreference: "declined",
    reasonForEncounter: "Retorno clínico sintético, sem assistência de IA.",
    assessment: "Avaliação manual sintética.",
    plan: "Conferir exames no retorno sintético.",
  },
  allergy: {
    category: "allergy",
    label: "Dipirona",
    details: "Urticária confirmada no cenário sintético.",
    status: "active",
  },
  narrativeOnly: "Refere alergia a dipirona.",
  negatedNarrative: "Nega alergia a dipirona.",
  // Only the middle item is contraindicated; the outer items are placeholders, not clinical guidance.
  medications: [
    medication("Produto fictício Alfa", "A"),
    medication("Dipirona", "B"),
    medication("Produto fictício Gama", "C"),
  ],
  replacement: medication("Produto fictício Beta", "B2"),
  exam: {
    requestedExams: ["Hemograma", "Ferritina"],
    clinicalIndication: "Revisão ambulatorial sintética.",
    notes: "",
  },
  followup: {
    startsAt: "2035-04-16T13:00:00.000Z",
    durationMinutes: 30,
    reason: "Retorno para revisão dos exames sintéticos.",
    notes: "",
  },
  secondClinician: {
    name: "Clínica Horizonte Fictícia",
    email: "horizonte@example.invalid",
    role: "clinician",
  },
  sync: {
    initial: "Evolução inicial sintética",
    offline: "Edição sintética desconectada",
    peer: "Resposta sintética do segundo cliente",
  },
} as const;
