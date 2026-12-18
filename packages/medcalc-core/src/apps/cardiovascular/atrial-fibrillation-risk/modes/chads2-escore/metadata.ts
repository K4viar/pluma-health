import type { CalculatorMetadata } from "../../../../../registry/contracts";

export const metadata: CalculatorMetadata = {
  id: "chads2-escore",
  name: "CHADS₂ Escore",
  category: "cardiovascular",
  description: "Pontua o CHADS2 histórico para comparação, sem orientar a anticoagulação atual",
  version: "2.0.0",
  references: [
    "Gage BF, et al. JAMA. 2001;285(22):2864-2870. DOI: 10.1001/jama.285.22.2864",
    "Cintra FD, et al. Diretriz Brasileira de Fibrilação Atrial – 2025. Arq Bras Cardiol. 2025;122(9):e20250618. DOI: 10.36660/abc.20250618",
    "Van Gelder IC, et al. 2024 ESC Guidelines for the management of atrial fibrillation. Eur Heart J. 2024;45(36):3314-3414. DOI: 10.1093/eurheartj/ehae176",
    "Joglar JA, et al. 2023 ACC/AHA/ACCP/HRS Guideline for the Diagnosis and Management of Atrial Fibrillation. Circulation. 2024;149:e1-e156. DOI: 10.1161/CIR.0000000000001193",
  ],
  tags: ["chads2", "fibrilação atrial", "avc", "ait", "anticoagulação", "whitebook"],
};
