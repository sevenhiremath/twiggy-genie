import { describe, expect, it } from "vitest";
import { orderLimits } from "@/lib/agent/limits";
import { formatSpeechText, resolveSpeechLocale } from "@/lib/voice";

describe("Winner upgrades: Voice ordering helpers & Hinglish server-locked limits", () => {
  it("formats markdown, rupee prices, and separators cleanly for speech synthesis", () => {
    expect(
      formatSpeechText("**Total ₹297.60** · ETA 17 min\n1 × Mysore Masala Dosa")
    ).toBe("Total rupees 297.60, ETA 17 min. 1 times Mysore Masala Dosa");
    expect(formatSpeechText("Order `ORD-12345678` placed!")).toBe(
      "Order ORD-12345678 placed!"
    );
  });

  it("picks en-IN vs hi-IN speech locale from language mode and Hinglish text", () => {
    expect(resolveSpeechLocale("en", "kuch teekha dikhao")).toBe("en-IN");
    expect(resolveSpeechLocale("hinglish", "Order placed")).toBe("hi-IN");
    expect(resolveSpeechLocale("auto", "kuch teekha veg 300 ke andar")).toBe("hi-IN");
    expect(resolveSpeechLocale("auto", "Order placed for Mysore Masala Dosa")).toBe("en-IN");
  });

  it("parses Hinglish budget and Jain constraints into server-enforced orderLimits", () => {
    const hinglish = orderLimits(null, "kuch teekha shakahari 300 ke andar bina pyaaz lehsun");
    expect(hinglish.budget).toBe(30_000);
    expect(hinglish.diet).toBe("jain");

    const english = orderLimits(null, "vegetarian under ₹350 without peanuts");
    expect(english.budget).toBe(35_000);
    expect(english.diet).toBe("veg");
    expect(english.allergens).toContain("peanut");
  });
});
