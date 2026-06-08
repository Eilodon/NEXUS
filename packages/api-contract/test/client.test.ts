import { NexusApiClient } from "../src/index";
import { expect, test } from "vitest";

test("NexusApiClient configures correctly", () => {
  const client = new NexusApiClient({ baseUrl: "http://localhost", apiKey: "test" });
  expect(client).toBeDefined();
});
