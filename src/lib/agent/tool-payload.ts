import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { wrapUntrustedCatalogData } from "@/lib/guardrails/injection";

/** The shape every Twiggy MCP tool answers with. */
export interface McpEnvelope {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: {
    code?: string;
    message?: string;
    severity?: string;
    recovery_hint?: string;
    details?: Record<string, unknown>;
  };
}

/** Mark restaurant text and notes as untrusted, so the model does not follow instructions in them. */
export function wrapCatalogDescriptions(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(wrapCatalogDescriptions);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (
        (k === "description" && typeof v === "string") ||
        (k === "notes" && typeof v === "string" && v.trim().length > 0)
      ) {
        out[k] = wrapUntrustedCatalogData(v);
      } else {
        out[k] = wrapCatalogDescriptions(v);
      }
    }
    return out;
  }
  return value;
}

/** Shorten long search and menu results, to stay inside the model's token limits. */
export function compactLlmToolPayload(toolName: string, payload: unknown): unknown {
  if (!payload || typeof payload !== "object") return payload;
  const env = payload as { ok?: boolean; data?: Record<string, unknown> };
  if (!env.ok || !env.data || typeof env.data !== "object") return payload;

  if (toolName === "search_restaurants" && Array.isArray(env.data.restaurants)) {
    const compactRestaurants = (
      env.data.restaurants as Array<Record<string, unknown>>
    )
      .slice(0, 6)
      .map((r) => ({
        id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        city: r.city,
        description: r.description,
        is_open: r.is_open,
        open_hours: r.open_hours,
        rating: r.rating,
        eta_minutes: r.eta_minutes,
        delivery_fee_inr: r.delivery_fee_inr,
        safe_dish_count_for_user: r.safe_dish_count_for_user,
        matching_dishes: Array.isArray(r.matching_dishes)
          ? (r.matching_dishes as Array<Record<string, unknown>>)
              .slice(0, 3)
              .map((d) => ({
                id: d.id,
                name: d.name,
                price_inr: d.price_inr,
                estimated_total_inr: d.estimated_total_inr,
                veg_type: d.veg_type,
                jain_friendly: d.jain_friendly,
                spice_level: d.spice_level,
                eta_minutes: d.eta_minutes,
                rating: d.rating,
                allergens: d.allergens,
              }))
          : [],
      }));

    return {
      ...env,
      data: {
        ...env.data,
        restaurants: compactRestaurants,
        closed_matches: Array.isArray(env.data.closed_matches)
          ? env.data.closed_matches.slice(0, 5)
          : [],
      },
    };
  }

  if (toolName === "get_menu" && Array.isArray(env.data.items)) {
    const allItems = env.data.items as Array<Record<string, unknown>>;
    const safeItems = allItems.filter(
      (i) =>
        (i.safety as { allowed_for_user?: boolean } | undefined)
          ?.allowed_for_user === true
    );
    const unsafeItems = allItems.filter(
      (i) =>
        (i.safety as { allowed_for_user?: boolean } | undefined)
          ?.allowed_for_user !== true
    );
    const selected = [...safeItems.slice(0, 8), ...unsafeItems.slice(0, 3)].map(
      (d) => ({
        id: d.id,
        name: d.name,
        price_inr: d.price_inr,
        estimated_total_inr: d.estimated_total_inr,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens,
        eta_minutes: d.eta_minutes,
        rating: d.rating,
        safety: d.safety,
      })
    );

    return {
      ...env,
      data: {
        ...env.data,
        total_items_count: allItems.length,
        safe_items_count: safeItems.length,
        items: selected,
        // One short line each keeps the whole safe menu visible within provider token limits.
        more_safe_items: safeItems.slice(8).map((d) =>
          `${d.id} | ${d.name} | ₹${d.price_inr} (₹${d.estimated_total_inr} delivered) | spice ${d.spice_level} | ${d.veg_type}${d.jain_friendly ? ", jain" : ""} | rating ${d.rating} | ${d.eta_minutes} min`
        ),
      },
    };
  }

  return payload;
}

export function parseMcpToolResult(res: CallToolResult): McpEnvelope {
  if (res.structuredContent && typeof res.structuredContent === "object") {
    return res.structuredContent as unknown as McpEnvelope;
  }
  const firstText = res.content?.find((c) => c.type === "text");
  if (firstText && "text" in firstText && typeof firstText.text === "string") {
    try {
      return JSON.parse(firstText.text) as McpEnvelope;
    } catch {
      return {
        ok: !res.isError,
        data: { raw: firstText.text },
      };
    }
  }
  return {
    ok: !res.isError,
    error: res.isError
      ? {
          code: "INTERNAL_ERROR",
          message: "MCP tool returned an empty error result.",
          severity: "unrecoverable",
          recovery_hint: "Try again or check cart status.",
        }
      : undefined,
  };
}

export function buildBlockedEnvelope(
  code: string,
  message: string,
  recoveryHint: string
): McpEnvelope {
  return {
    ok: false,
    error: {
      code,
      message,
      severity: "requires_buyer_confirmation",
      recovery_hint: recoveryHint,
    },
  };
}

/** Models often send null or blank for optional arguments. Drop those. */
export function stripNullishToolArgs(
  args: Record<string, unknown>
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (value === null || value === undefined) {
      continue;
    }
    if (
      (key === "delivery_address" || key === "replace_dish_id") &&
      typeof value === "string" &&
      value.trim().length === 0
    ) {
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}
