import { RxCatalogOutput } from "@pluma/contracts/rx/protocol";
import { Schema } from "effect";
import part0 from "./reference-alergias-e-anafilaxia.json";
import part1 from "./reference-cardiologia-e-vascular.json";
import part2 from "./reference-cirurgia-e-abdome-agudo.json";
import part3 from "./reference-cuidados-paliativos.json";
import part4 from "./reference-dermatologia.json";
import part5 from "./reference-endocrinologia-e-eletrolitos.json";
import part6 from "./reference-gastroenterologia-e-hepatologia.json";
import part7 from "./reference-ginecologia-e-ist.json";
import part8 from "./reference-hematologia.json";
import part9 from "./reference-hemoterapia-e-farmacologia.json";
import part10 from "./reference-infectologia.json";
import part11 from "./reference-neurologia.json";
import part12 from "./reference-obstetricia.json";
import part13 from "./reference-ortopedia-e-reumatologia.json";
import part14 from "./reference-otorrinolaringologia-e-oftalmologia.json";
import part15 from "./reference-pneumologia.json";
import part16 from "./reference-psiquiatria.json";
import part17 from "./reference-toxicologia.json";
import part18 from "./reference-trauma-e-animais-peconhentos.json";
import part19 from "./reference-urologia.json";
import part20 from "./reference-via-aerea-e-procedimentos.json";

export const referenceProtocols = Schema.decodeUnknownSync(RxCatalogOutput)({
  protocols: [
    part0,
    part1,
    part2,
    part3,
    part4,
    part5,
    part6,
    part7,
    part8,
    part9,
    part10,
    part11,
    part12,
    part13,
    part14,
    part15,
    part16,
    part17,
    part18,
    part19,
    part20,
  ].flat(),
}).protocols;
