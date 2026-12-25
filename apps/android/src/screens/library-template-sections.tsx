import { useState, type Dispatch, type SetStateAction } from "react";
import {
  clinicalTemplateFields,
  clinicalTemplateFieldKinds,
  type ClinicalTemplateFieldKind,
} from "@pluma/shared/rich-text";
import {
  createTemplateSection,
  appendTemplateSectionField,
  moveTemplateSection,
  removeTemplateSectionField,
  updateTemplateSection,
  type TemplateSection,
} from "@pluma/client-runtime/template-sections";
import { View } from "react-native";
import { Action, ActionRow, Field, Message, Section, SelectField } from "../ui";

export function TemplateSections({
  sections,
  change,
  newKey,
}: {
  sections: TemplateSection[];
  change: Dispatch<SetStateAction<TemplateSection[]>>;
  newKey: () => string;
}) {
  const [target, setTarget] = useState<string>();
  const [label, setLabel] = useState("");
  const [instruction, setInstruction] = useState("");
  const [kind, setKind] = useState<ClinicalTemplateFieldKind>("narrative");
  const [previewOpen, setPreviewOpen] = useState(false);
  return (
    <Section title="Seções do documento">
      <Message muted>
        Edite e organize cada seção. Ao alterar seu texto, ela será salva como parágrafos; as demais
        seções manterão a formatação original.
      </Message>
      {sections.map((section, index) => {
        const fields = clinicalTemplateFields({ content: section.nodes });
        return (
          <Section key={section.key} title={`Seção ${index + 1}`}>
            <Field
              label={`Título da seção ${index + 1}`}
              value={section.title}
              maxLength={200}
              onChangeText={(title) =>
                change((current) => updateTemplateSection(current, section.key, { title }))
              }
            />
            <Field
              label={`Texto da seção ${index + 1}`}
              value={section.body}
              maxLength={12000}
              multiline
              editable={!fields.length}
              onChangeText={(body) =>
                change((current) => updateTemplateSection(current, section.key, { body }))
              }
            />
            {fields.length > 0 && (
              <Message muted>
                Esta seção contém campos de IA. O texto fixo e a formatação são preservados; use o
                editor Web para alterações de texto livre.
              </Message>
            )}
            {fields.map((field) => (
              <ActionRow key={field.id}>
                <Message>
                  {field.label} — {field.kind ?? "narrative"}: {field.instruction}
                </Message>
                <Action
                  secondary
                  size="sm"
                  label={`Remover campo ${field.label}`}
                  onPress={() =>
                    change((current) => removeTemplateSectionField(current, section.key, field.id))
                  }
                />
              </ActionRow>
            ))}
            {target === section.key ? (
              <>
                <Field
                  label="Nome do campo IA"
                  value={label}
                  maxLength={120}
                  onChangeText={setLabel}
                />
                <SelectField
                  label="Tipo de campo"
                  value={kind}
                  options={[
                    ["narrative", "Narrativa clínica"],
                    ["observation", "Achado clínico"],
                    ["measurement", "Medida ou valor"],
                    ["result", "Resultado de exame"],
                    ["status", "Estado ou presença/ausência"],
                  ]}
                  onChange={setKind}
                />
                <Field
                  label="Instrução do campo IA"
                  value={instruction}
                  multiline
                  maxLength={2000}
                  onChangeText={setInstruction}
                />
                <ActionRow>
                  <Action
                    label="Inserir campo IA"
                    disabled={!label.trim() || !instruction.trim()}
                    onPress={() => {
                      change((current) =>
                        appendTemplateSectionField(current, section.key, {
                          id: newKey(),
                          label: label.trim(),
                          instruction: instruction.trim(),
                          kind,
                        }),
                      );
                      setTarget(undefined);
                      setLabel("");
                      setInstruction("");
                    }}
                  />
                  <Action secondary label="Cancelar campo" onPress={() => setTarget(undefined)} />
                </ActionRow>
              </>
            ) : (
              <Action
                secondary
                label="Adicionar campo IA"
                onPress={() => {
                  setTarget(section.key);
                  setLabel("");
                  setInstruction("");
                  setKind(clinicalTemplateFieldKinds[0]);
                }}
              />
            )}
            <ActionRow>
              <Action
                secondary
                label={`Subir seção ${index + 1}`}
                disabled={index === 0}
                onPress={() => change((current) => moveTemplateSection(current, section.key, -1))}
              />
              <Action
                secondary
                label={`Descer seção ${index + 1}`}
                disabled={index === sections.length - 1}
                onPress={() => change((current) => moveTemplateSection(current, section.key, 1))}
              />
              <Action
                secondary
                icon="trash-2"
                label={`Remover seção ${index + 1}`}
                disabled={sections.length === 1}
                onPress={() =>
                  change((current) => current.filter((item) => item.key !== section.key))
                }
              />
            </ActionRow>
          </Section>
        );
      })}
      <Action
        secondary
        icon="plus"
        label="Adicionar seção"
        onPress={() => change((current) => [...current, createTemplateSection(newKey())])}
      />
      <Action
        secondary
        label={previewOpen ? "Recolher prévia do modelo" : "Ver prévia do modelo"}
        onPress={() => setPreviewOpen(!previewOpen)}
      />
      {previewOpen
        ? sections.map((section, index) => {
            const previewFields = clinicalTemplateFields({ content: section.nodes });
            const previewText = [
              section.body.trim(),
              ...previewFields.map((field) => `[IA: ${field.label}]`),
            ]
              .filter(Boolean)
              .join("\n");
            return (
              <View key={section.key} style={{ gap: 4 }}>
                <Message strong>{section.title || `Seção ${index + 1}`}</Message>
                <Message muted={!previewText}>{previewText || "Seção sem texto inicial."}</Message>
              </View>
            );
          })
        : null}
    </Section>
  );
}
