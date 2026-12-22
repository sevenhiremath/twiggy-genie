import { describe, expect, it, vi } from "vitest";
import { isTransientDbError, withDbReadRetry } from "@/db";
import { buildSystemPrompt } from "@/lib/agent/system-prompt";

describe("Day 5 hardening: Neon connect-timeout transient retry", () => {
  it("matches Neon connect-timeout and unexpected termination messages", () => {
    expect(
      isTransientDbError(new Error("Connection terminated due to connection timeout"))
    ).toBe(true);
    expect(
      isTransientDbError(new Error("timeout exceeded when trying to connect"))
    ).toBe(true);
    expect(
      isTransientDbError(new Error("Connection terminated unexpectedly"))
    ).toBe(true);

    // Nested cause wrapping a Neon timeout
    const wrapped = new Error("Failed query: SELECT 1", {
      cause: new Error("timeout exceeded when trying to connect"),
    });
    expect(isTransientDbError(wrapped)).toBe(true);

    // Known transient Postgres/Node codes
    expect(isTransientDbError(Object.assign(new Error("admin shutdown"), { code: "57P01" }))).toBe(
      true
    );
    expect(isTransientDbError(Object.assign(new Error("reset"), { code: "ECONNRESET" }))).toBe(
      true
    );

    // Non-transient errors must never retry
    expect(isTransientDbError(Object.assign(new Error("duplicate key"), { code: "23505" }))).toBe(
      false
    );
    expect(isTransientDbError(new Error("syntax error at or near SELECT"))).toBe(false);
    expect(isTransientDbError(null)).toBe(false);
  });

  it("retries at most once on connect-timeout errors and fails immediately on non-transient errors", async () => {
    const flakyTimeout = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("Connection terminated due to connection timeout"))
      .mockResolvedValueOnce("ok");

    await expect(withDbReadRetry(flakyTimeout)).resolves.toBe("ok");
    expect(flakyTimeout).toHaveBeenCalledTimes(2);

    const flakyPoolTimeout = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("timeout exceeded when trying to connect"))
      .mockResolvedValueOnce("recovered");

    await expect(withDbReadRetry(flakyPoolTimeout)).resolves.toBe("recovered");
    expect(flakyPoolTimeout).toHaveBeenCalledTimes(2);

    const alwaysFails = vi
      .fn<() => Promise<string>>()
      .mockRejectedValue(new Error("Connection terminated due to connection timeout"));

    await expect(withDbReadRetry(alwaysFails)).rejects.toThrow(
      "Connection terminated due to connection timeout"
    );
    expect(alwaysFails).toHaveBeenCalledTimes(2);

    const nonTransient = vi
      .fn<() => Promise<string>>()
      .mockRejectedValue(new Error("duplicate key value violates unique constraint"));

    await expect(withDbReadRetry(nonTransient)).rejects.toThrow("duplicate key");
    expect(nonTransient).toHaveBeenCalledTimes(1);
  });
});

describe("Day 5 hardening: Genie conversational voice rules", () => {
  it("bans RLHF filler, AI buzzwords, em/en dashes, and decorative emojis while preserving domain accuracy", () => {
    const prompt = buildSystemPrompt({
      contextSummary: "USER PROFILE",
      languageMode: "en",
      city: "Bengaluru",
    });

    // Natural voice & bans
    expect(prompt).toContain("Certainly!");
    expect(prompt).toContain("Great choice!");
    expect(prompt).toContain("I'd be happy to");
    expect(prompt).toContain("Let me know if you need anything else");
    expect(prompt).toContain("delve");
    expect(prompt).toContain("seamless");
    expect(prompt).toContain("em/en dashes");
    expect(prompt).toContain("decorative emojis");
    expect(prompt).toContain("plain verbs");
    expect(prompt).toContain("natural contractions");

    // Must NOT impose the 20-45 word DM cap
    expect(prompt).not.toMatch(/20\s*[–-]\s*45\s*word/i);

    // Must explicitly preserve exact domain tokens and clarifying questions
    expect(prompt).toContain("ORD-...");
    expect(prompt).toContain("₹ prices");
    expect(prompt).toContain("gluten-free");
    expect(prompt).toContain("non-veg");
    expect(prompt).toContain("allergen/gap explanations");
    expect(prompt).toContain("? clarifying questions");
  });
});
