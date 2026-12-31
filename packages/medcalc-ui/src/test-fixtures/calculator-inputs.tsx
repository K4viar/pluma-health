import { CalculatorDateInput } from "../shared/components/calculator/CalculatorDateInput";
import { CalculatorDateTimeInput } from "../shared/components/calculator/CalculatorDateTimeInput";
import { useCallback, useState, type ChangeEvent } from "react";
import { createRoot } from "react-dom/client";
import { CalculatorNumberInput } from "../shared/components/calculator/CalculatorNumberInput";

const inputStyle = { fontWeight: 500 };

function DateForm() {
  const [date, setDate] = useState({ draft: "", confirmed: "" });
  const Picker = location.hash === "#date-time" ? CalculatorDateTimeInput : CalculatorDateInput;
  const edit = useCallback((draft: string) => {
    setDate((current) => ({ ...current, draft }));
  }, []);
  const confirm = useCallback(() => {
    setDate((current) => ({ ...current, confirmed: current.draft }));
  }, []);
  return (
    <>
      <Picker label="Data" value={date.draft} onChange={edit} onBlur={confirm} />
      <output aria-label="Data confirmada">{date.confirmed}</output>
    </>
  );
}

function NumberForm() {
  const [value, setValue] = useState("123,45");
  const [unit, setUnit] = useState("mL/min/1,73 m²");
  const changeUnit = useCallback((event: ChangeEvent<HTMLSelectElement>) => {
    setUnit(event.target.value);
  }, []);
  return (
    <>
      <select aria-label="Unidade" value={unit} onChange={changeUnit}>
        <option value="mL/min/1,73 m²">Longa</option>
        <option value="mg/dL">Curta</option>
        <option value="">Sem unidade</option>
      </select>
      <CalculatorNumberInput
        aria-label="Medida"
        value={value}
        onChange={setValue}
        unit={unit}
        size={location.hash === "#compact" ? "compact" : "default"}
        style={inputStyle}
      />
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing test root");
const isCalendar = ["#date", "#date-time"].includes(location.hash);
createRoot(root).render(isCalendar ? <DateForm /> : <NumberForm />);
