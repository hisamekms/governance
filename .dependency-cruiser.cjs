// Architecture rules, checked statically in CI (`npm run lint:deps`). See docs/design.md "Layers".
const CORE = '^packages/core/src';
const TEST = '(\\.test\\.ts$|/generated/domaintrail/tests/|^tests/)';

module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      comment: 'Generated DomainTrail test helpers reference each other type-only across contexts; they are not edited by hand.',
      severity: 'error',
      from: { pathNot: '/generated/domaintrail/tests/' },
      to: { circular: true },
    },
    {
      name: 'domain-is-pure',
      comment: 'Domain code knows nothing of use cases, adapters, presentation, Node APIs or test doubles.',
      severity: 'error',
      from: { path: `${CORE}/[^/]+/domain/`, pathNot: TEST },
      to: { pathNot: [`${CORE}/[^/]+/domain/`, `${CORE}/shared/`, `${CORE}/generated/domaintrail/[^/]+\\.ts$`, '^packages/contracts/', 'node_modules/typebox/'] },
    },
    {
      name: 'domain-stays-in-its-context',
      comment: 'A domain layer never reaches into another bounded context; coordination happens in application code.',
      severity: 'error',
      from: { path: `${CORE}/([^/]+)/domain/` },
      to: { path: `${CORE}/(definition|governance|change-management)/`, pathNot: `${CORE}/$1/` },
    },
    {
      name: 'cross-context-through-public-api',
      comment: 'Another bounded context is only used through its index.ts.',
      severity: 'error',
      from: { path: `${CORE}/([^/]+)/` },
      to: { path: `${CORE}/(definition|governance|change-management)/.+`, pathNot: [`${CORE}/$1/`, `${CORE}/[^/]+/index\\.ts$`] },
    },
    {
      name: 'core-has-no-adapters',
      comment: 'Core (domain and application) depends on ports, never on infrastructure, apps, or I/O libraries.',
      severity: 'error',
      from: { path: `${CORE}/`, pathNot: [TEST, `${CORE}/testing/`] },
      to: { pathNot: [`${CORE}/`, '^packages/contracts/', 'node_modules/typebox/'] },
    },
    {
      name: 'test-doubles-only-in-tests',
      severity: 'error',
      from: { pathNot: TEST },
      to: { path: `${CORE}/testing/` },
    },
    {
      name: 'contracts-are-independent',
      comment: 'Public contracts depend on nothing internal and not on DomainTrail.',
      severity: 'error',
      from: { path: '^packages/contracts/src/', pathNot: TEST },
      to: { pathNot: ['^packages/contracts/', 'node_modules/typebox/'] },
    },
    {
      name: 'infrastructure-not-on-apps',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'mcp-is-a-thin-client',
      comment: 'MCP reaches Governance only through the HTTP API: no core, no infrastructure, no database.',
      severity: 'error',
      from: { path: '^apps/mcp/src/', pathNot: TEST },
      to: { path: ['^packages/core/', '^packages/infrastructure/', '^apps/backend/', 'node:sqlite'] },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(/dist/|\\.d\\.ts$)' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
    enhancedResolveOptions: { conditionNames: ['source', 'import', 'node', 'default'], exportsFields: ['exports'], extensions: ['.ts', '.js'] },
    moduleSystems: ['es6'],
  },
};
