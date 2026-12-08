module.exports = {
  forbidden: [
    { name: "no-cycle", severity: "error", from: {}, to: { circular: true }},
    { name: "no-private-intermodule", severity: "error", from: {path: "apps/api/src/modules/fixture-a/"}, to: {path: "apps/api/src/modules/fixture-b/private"}},
  ],
  options: {
    tsConfig: {fileName: "apps/web/tsconfig.json"},
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {exportsFields: ["exports"], conditionNames: ["import", "node", "default"]},
    doNotFollow: {path: "node_modules"},
  },
}
