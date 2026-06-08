import { test, expect, describe, afterEach } from "vitest";
import { SSIAdapter } from "../src/adapters/exchanges/SSIAdapter.js";

describe("SSIAdapter Safety Config", () => {
  const originalEnv = process.env.NEXUS_ENABLE_SSI_LIVE;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.NEXUS_ENABLE_SSI_LIVE;
    } else {
      process.env.NEXUS_ENABLE_SSI_LIVE = originalEnv;
    }
  });

  test("throws error if initialized in live mode without NEXUS_ENABLE_SSI_LIVE=true", () => {
    process.env.NEXUS_ENABLE_SSI_LIVE = "false";
    
    expect(() => {
      new SSIAdapter({ 
        consumerKey: "test", 
        consumerSecret: "test", 
        account: "test", 
        sandbox: false 
      });
    }).toThrowError(/SSI live trading disabled/);
  });

  test("succeeds if initialized in live mode with NEXUS_ENABLE_SSI_LIVE=true", () => {
    process.env.NEXUS_ENABLE_SSI_LIVE = "true";
    
    expect(() => {
      new SSIAdapter({ 
        consumerKey: "test", 
        consumerSecret: "test", 
        account: "test", 
        sandbox: false 
      });
    }).not.toThrow();
  });

  test("succeeds if sandbox is true regardless of NEXUS_ENABLE_SSI_LIVE", () => {
    process.env.NEXUS_ENABLE_SSI_LIVE = "false";
    
    expect(() => {
      new SSIAdapter({ 
        consumerKey: "test", 
        consumerSecret: "test", 
        account: "test", 
        sandbox: true 
      });
    }).not.toThrow();
  });
});
