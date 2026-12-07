const override = {
  fetch: { includeHttpResponseReturnType: false },
  mutator: { path: "./src/transport.ts", name: "request" },
};

const output = {
  client: "react-query",
  httpClient: "fetch",
  formatter: "biome",
  tsconfig: "./tsconfig.json",
  override,
};

export default {
  forge: {
    input: "./generated/openapi.json",
    output: { ...output, target: "./generated/client.ts" },
  },
  fixture: {
    input: {
      target: "./test/generated/openapi.json",
      filters: {
        mode: "include",
        operationIds: ["echoFixture", "emptyFixture"],
      },
    },
    output: { ...output, target: "./test/generated/client.ts" },
  },
};
