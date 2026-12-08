import { describe, expect, it } from "vitest";
import { AgentError } from "./errors.js";

describe("AgentError", () => {
  it("captures code, message, retryable flag, cause, and metadata", () => {
    const rootCause = new Error("socket hang up");
    const err = new AgentError("PROVIDER_NETWORK", "Upstream network timeout", {
      retryable: true,
      metadata: { attempt: 2 },
      cause: rootCause,
    });

    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("AgentError");
    expect(err.code).toBe("PROVIDER_NETWORK");
    expect(err.message).toBe("Upstream network timeout");
    expect(err.retryable).toBe(true);
    expect(err.metadata).toEqual({ attempt: 2 });
    expect(err.cause).toBe(rootCause);
  });

  it("defaults retryable to false and omits metadata when unset", () => {
    const err = new AgentError("CONFIG_INVALID", "Bad config");

    expect(err.retryable).toBe(false);
    expect(err.metadata).toBeUndefined();
    expect(err.cause).toBeUndefined();
  });
});
