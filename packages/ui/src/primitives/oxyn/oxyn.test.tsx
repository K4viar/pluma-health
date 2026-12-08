import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ArcRings, DotCircle, DotSquare, NoiseRings, WaveBars } from "../../index";

test("renders semantic output wrappers with Portuguese labels by default", () => {
  const noiseHtml = renderToStaticMarkup(<NoiseRings animation="think" size={32} />);
  expect(noiseHtml).toContain("<output");
  expect(noiseHtml).toContain('aria-label="Processando"');
  expect(noiseHtml).toContain("<canvas");

  const circleHtml = renderToStaticMarkup(
    <DotCircle animation="search" size={24} label="Buscando pacientes" />,
  );
  expect(circleHtml).toContain('aria-label="Buscando pacientes"');

  const squareHtml = renderToStaticMarkup(
    <DotSquare animation="edit" size={28} label="Redigindo rascunho clínico" />,
  );
  expect(squareHtml).toContain('aria-label="Redigindo rascunho clínico"');

  const waveHtml = renderToStaticMarkup(<WaveBars animation="think" size={24} />);
  expect(waveHtml).toContain("<output");
  expect(waveHtml).toContain('aria-label="Ouvindo"');
  expect(waveHtml).toContain("<canvas");

  const arcHtml = renderToStaticMarkup(<ArcRings animation="assemble" size={32} />);
  expect(arcHtml).toContain("<output");
  expect(arcHtml).toContain('aria-label="Verificando"');
  expect(arcHtml).toContain("<canvas");
});

test("hides decorative loaders from assistive technologies", () => {
  const html = renderToStaticMarkup(
    <NoiseRings animation="voice" level={0.6} size={40} decorative />,
  );
  expect(html).not.toContain("<output");
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain("<canvas");

  const waveHtml = renderToStaticMarkup(<WaveBars animation="upload" size={18} decorative />);
  expect(waveHtml).not.toContain("<output");
  expect(waveHtml).toContain('aria-hidden="true"');

  const arcHtml = renderToStaticMarkup(<ArcRings animation="transfer" size={20} decorative />);
  expect(arcHtml).not.toContain("<output");
  expect(arcHtml).toContain('aria-hidden="true"');
});
