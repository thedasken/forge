export default {
  spike: {
    input: "./generated/openapi.json",
    output: {
      target: "./generated/client.ts",
      client: "react-query",
      httpClient: "fetch",
      formatter: "biome",
      tsconfig: "../../tsconfig.json",
    },
  },
};
