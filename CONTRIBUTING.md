# Como contribuir com o Pluma Health

O Pluma Health é mantido com foco em segurança clínica, isolamento criptográfico do cofre e verificação formal. A capacidade de revisão é limitada; abrir um Pull Request não garante revisão imediata nem merge.

## Segurança primeiro

- **Vulnerabilidades:** nunca abra issues ou PRs públicos para falhas de segurança. Use o canal privado descrito em [SECURITY.md](SECURITY.md).
- **Privacidade:** nunca envie dados reais de pacientes, prontuários, cofres `.plumavault`, deltas `.plumadelta`, chaves ou credenciais em commits, testes, logs ou capturas de tela. Use exclusivamente registros sintéticos e domínios `.invalid`.

## Escopo das contribuições

- **Correções de bugs** reproduzíveis são a principal forma de contribuir.
- **Mudanças maiores ou novas funcionalidades:** abra uma issue antes de implementar para alinhar o escopo e evitar trabalho descartado.
- **Fora do escopo do projeto:** diagnóstico ou prescrição autônoma por IA, faturamento/convênios, FHIR, ingestão oficial de CID/bulários, bancos locais nos clientes Web/Android ou hospedagem SaaS/VPS como arquitetura primária.

## Regras para Pull Requests

1. **Um problema por PR.** Evite misturar refatorações amplas com correções pontuais.
2. **Contratos e segurança clínica preservados.**
   - Toda proposta de IA exige aprovação explícita do profissional antes de gravar no prontuário.
   - Alertas bloqueantes de prescrição (`severity: "blocking"`) devem impedir emissão.
   - Fórmulas, pontos de corte e classificações do MedCalc vivem em `formal/medcalc-lean/` e não podem ser duplicados na UI.
3. **Verificação real.** Informe no PR exatamente quais comandos/testes executou e o que observou. Antes de enviar, rode localmente os portões relevantes:
   - `bun fmt --no-script --check`
   - `bun run lint`
   - `bun run check:boundaries`
   - `bun run typecheck` e `bun run tools:typecheck`
   - `bun run test` e `bun run hygiene`
   - `bun run lean:verify -- --check-only` (se tocar em `formal/medcalc-lean/` ou documentação gerada do MedCalc)
4. **CI de colaboradores externos:** workflows em PRs externos aguardam aprovação manual da manutenção antes de rodar no GitHub Actions.

## Licença

O código do Pluma Health é distribuído sob a [Sustainable Use License v1.0](LICENSE). Ao enviar um Pull Request, você concorda que sua contribuição poderá ser distribuída sob a mesma licença do repositório.

Repeated local Linux web builds can reuse a private ahead-of-time Vite builder. Use `bun run --filter @pluma/web build:node` for the original CLI or `bun run verify:web-builder` for strict cold/warm artifact parity. See [builder operation and cache cleanup](docs/architecture/vite-builder.md).
