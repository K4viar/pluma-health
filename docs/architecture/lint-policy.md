# Lint e compilação React

`bun run lint` exige zero avisos e erros no código inteiro. Não há baseline de avisos aceitos.
O comando usa o linter nativo do Bun fixado no projeto e também executa a política de comentários e a
checagem de compilação de todas as fontes de frontend, inclusive componentes fora do grafo de
importação da versão atual. `bun run lint:strict` é um alias desse mesmo gate.

## Referências estáveis no frontend

Web e Android usam `babel-plugin-react-compiler` configurado para o alvo React do repositório. O Vite usa
`reactCompilerPreset`; o Metro executa o compilador antes das outras transformações e limita
sua atuação ao código Android do projeto. As duas configurações usam `panicThreshold: all_errors`.
A checagem de lint coleta todos os diagnósticos e falha se algum componente ou hook elegível
for ignorado ou tiver erro. Dependências de terceiros não são recompiladas pelo Metro.

As tarefas de bundle Android incluem os pacotes compartilhados, o manifesto raiz e o lockfile
como entradas do cache Gradle. Uma alteração nesses arquivos precisa reconstruir o bundle,
mesmo quando nenhum arquivo dentro de `apps/android` mudou.

As quatro regras `react-perf/jsx-no-*` que exigem memoização manual não são aplicadas aos
arquivos JSX dessas interfaces nem a seus testes de renderização. A responsabilidade passou
para o compilador efetivamente instalado no build. As verificações de hooks, efeitos, pureza,
imutabilidade e referências continuam ativas; `use no memo` não é uma forma de passar no gate.
Fora desses arquivos, as regras de props continuam habilitadas e dispensam apenas elementos
DOM nativos, que não comparam props como um componente memoizado.

Referências: [instalação do React Compiler](https://react.dev/learn/react-compiler/installation),
[uso de useCallback](https://react.dev/reference/react/useCallback) e
[regra de callbacks do Oxlint](https://oxc.rs/docs/guide/usage/linter/rules/react_perf/jsx-no-new-function-as-prop).

## Efeitos nas funcionalidades Web

Prefira estado derivado durante o render, manipuladores de evento e TanStack Query. Quando for
preciso sincronizar com sistemas externos (WebSocket, eventos de janela, áudio ou timers), use
`useEffect` limpo dentro de hooks dedicados e valide com o React Compiler e
`react-hooks/set-state-in-effect`.

## Exceções que preservam contratos

A configuração em `bunfig.toml` mantém `correctness`, `suspicious` e `perf` ativos sem exclusão
geral de módulos de produção:

- `oxc/no-map-spread` fica desabilitado globalmente para preservar cópias imutáveis compatíveis com
  o React Compiler e as projeções.
- `no-await-in-loop` permanece ativo no código de produção e fica desabilitado apenas em arquivos de
  teste e invariantes (`*.test.*`, `*.spec.*`, `bun-test/**`, `quality/e2e/**`, `formal/invariants/*.ts`).
- `_tag` é o discriminante público do Effect. `YText` implementa sua própria conversão para
  texto. A configuração reconhece esses contratos, sem permitir nomes arbitrários ou a
  conversão de objetos comuns para `[object Object]`.
- Folhas de estilo e os módulos Android de inicialização têm importação por efeito colateral
  explícita. A extensão de `Array` é permitida somente no arquivo de polyfills; esse arquivo
  instala métodos ausentes do Hermes, sem substituir implementações existentes.
- Diálogos nativos recebem eventos de teclado e do fundo; fieldsets observam foco dos controles
  filhos; details recebe Escape. A regra de acessibilidade permite esses eventos nesses elementos,
  mantendo a verificação de controles que só funcionam com mouse. Widgets ricos sem equivalente
  HTML e limitações comprovadas de tipos usam justificativas locais restritas.
- A região rolável do calendário da agenda recebe foco para permitir rolagem horizontal por teclado.

`tooling/check-comments.mjs` proíbe `@ts-ignore` e `@ts-nocheck`, e exige justificativa explícita
(`-- motivo`) em qualquer diretiva `eslint-disable`, `oxlint-disable` ou `@ts-expect-error`.
`reportUnusedDisableDirectives = "error"` garante que diretivas sem efeito sejam removidas.


## Como executar o gate

Rode `bun run lint` na raiz. O comando verifica primeiro o contrato da ferramenta,
mantém política de comentários e modos de arquivo, executa o linter nativo com
`--no-script --threads=4 --max-warnings=0` e checa a compilação React.
O contrato rejeita configurações ESLint/Oxlint externas que poderiam sobrescrever regras
locais. Em Bun 1.5.0, usar `--no-config-lookup` sem preservar os defaults perde cobertura.

Para verificar a formatação, a CI chama `bun fmt --no-script --check` diretamente.
O alias local `bun run fmt:check` continua disponível. Ver [auditoria do toolchain](bun-toolchain-audit.md)
para tempos, memória, extensões, paridade e exceções que continuam em Node.
