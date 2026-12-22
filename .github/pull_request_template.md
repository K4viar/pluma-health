<!--
Leia CONTRIBUTING.md antes de abrir um PR.
Mantenha cada PR focado em um único problema e inclua evidências reais de verificação.
Nunca inclua dados reais de pacientes, cofres, credenciais ou segredos.
-->

## Problema

<!-- Explique em poucas linhas o problema corrigido ou a melhoria proposta e vincule a issue correspondente, se houver. -->

## Mudança

<!-- Resuma o que foi alterado e por que os arquivos modificados fazem parte da mesma solução. -->

## Verificação

<!-- Descreva os comandos, testes e verificações manuais efetivamente executados e o resultado observado. -->

- [ ] Sem dados reais de pacientes, cofres ou credenciais no diff ou em anexos.
- [ ] Alterações clínicas / MedCalc seguem Lean como fonte de verdade e preservam as barreiras de segurança (aprovação explícita e alertas bloqueantes de Rx).
- [ ] `bun fmt --no-script --check`, `bun run lint`, `bun run typecheck` e testes relevantes passaram localmente.
