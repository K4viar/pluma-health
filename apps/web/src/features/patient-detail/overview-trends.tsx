import { labCollectionDateLabel, labValueLabel } from "@medsuite/client-runtime/lab-review";
import { useId, useState } from "react";
import { Button, Field, Select } from "../../components/ui/primitives";
import type { TrendSeries } from "./overview-data";

const limit = 200;
const numberLabel = (value: number) =>
  value.toLocaleString("pt-BR", { maximumSignificantDigits: 8 });
const dayTime = (day: string) => Date.parse(day + "T00:00:00Z");

export function OverviewTrends({ series }: { series: readonly TrendSeries[] }) {
  const labelId = useId();
  const [selected, setSelected] = useState("");
  const [showTable, setShowTable] = useState(false);
  const [tableLimit, setTableLimit] = useState(20);
  const current = series.find(({ id }) => id === selected) ?? series[0];
  if (!current)
    return (
      <p className="text-xs text-clinical-muted">
        São necessárias medidas numéricas comparáveis em pelo menos duas datas.
      </p>
    );
  const points = current.points.slice(-limit);
  const start = dayTime(points[0]!.day);
  const end = dayTime(points.at(-1)!.day);
  const min = Math.min(...points.map(({ value }) => value));
  const max = Math.max(...points.map(({ value }) => value));
  const padding = max === min ? Math.max(Math.abs(min) * 0.05, 0.1) : (max - min) * 0.1;
  const low = min - padding;
  const high = max + padding;
  const x = (date: string) =>
    start === end ? 214 : 48 + ((dayTime(date) - start) / (end - start)) * 332;
  const y = (value: number) => 12 + ((high - value) / (high - low)) * 120;
  const ticks = [high, (high + low) / 2, low];
  return (
    <div className="grid gap-2 min-w-0">
      <Field label="Parâmetro">
        <Select
          value={current.id}
          onChange={(event) => {
            setSelected(event.target.value);
            setTableLimit(20);
          }}
        >
          {series.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label} ({item.unit})
            </option>
          ))}
        </Select>
      </Field>
      <figure className="rounded-md border border-clinical-border p-2 min-w-0">
        <figcaption id={labelId} className="text-xs font-medium">
          {current.label} · {current.unit} · {points.length} de {current.points.length} medidas
        </figcaption>
        <svg
          viewBox="0 0 400 164"
          aria-labelledby={labelId}
          className="w-full max-h-72 text-clinical-primary"
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                x1="48"
                x2="380"
                y1={y(tick)}
                y2={y(tick)}
                stroke="currentColor"
                strokeOpacity=".2"
                strokeDasharray="3 3"
              />
              <text x="43" y={y(tick) + 4} textAnchor="end" fontSize="10" fill="currentColor">
                {numberLabel(tick)}
              </text>
            </g>
          ))}
          {points.map((point) => (
            <circle
              key={point.id}
              cx={x(point.day)}
              cy={y(point.value)}
              r="3.5"
              fill="currentColor"
              opacity=".8"
            >
              <title>
                {labCollectionDateLabel(point.date)}: {labValueLabel(point.value, current.unit)}
              </title>
            </circle>
          ))}
          <text x="48" y="153" fontSize="10" fill="currentColor">
            {labCollectionDateLabel(points[0]!.day)}
          </text>
          {start !== end ? (
            <text x="380" y="153" textAnchor="end" fontSize="10" fill="currentColor">
              {labCollectionDateLabel(points.at(-1)!.day)}
            </text>
          ) : null}
        </svg>
        <p className="text-xs text-clinical-muted">
          Cada ponto é uma medida registrada; valores do mesmo dia compartilham a posição
          horizontal. Escala ajustada aos valores, sem interpolação nem classificação clínica.
        </p>
        {current.points.length > limit ? (
          <p className="mt-1 text-xs text-clinical-muted">
            Gráfico limitado às {limit} medidas mais recentes; consulte os demais valores na lista.
          </p>
        ) : null}
      </figure>
      <Button
        size="sm"
        variant="ghost"
        className="justify-self-start"
        aria-expanded={showTable}
        onClick={() => setShowTable(!showTable)}
      >
        {showTable ? "Ocultar valores" : "Conferir valores"} ({current.points.length})
      </Button>
      {showTable ? (
        <div>
          <table className="w-full text-left text-xs">
            <thead>
              <tr>
                <th scope="col" className="py-1">
                  Data da medida
                </th>
                <th scope="col" className="py-1 text-right">
                  Valor
                </th>
              </tr>
            </thead>
            <tbody>
              {current.points
                .toReversed()
                .slice(0, tableLimit)
                .map((point) => (
                  <tr key={point.id} className="border-t border-clinical-border">
                    <td className="py-1.5">{labCollectionDateLabel(point.date)}</td>
                    <td className="py-1.5 text-right tabular-nums">
                      {labValueLabel(point.value, current.unit)}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
          {tableLimit < current.points.length ? (
            <Button size="sm" variant="ghost" onClick={() => setTableLimit(tableLimit + 20)}>
              Mostrar mais valores
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
