// Check the meaning of the order independently of the model's success messages.
interface Dish {
  name: string;
  spice_level: number;
  restaurant_id: string;
}
export function checkRequestedFood(
  request: string, dishes: Dish[], eta: number | undefined, cuisine: string | undefined,
): string[] {
  const reasons: string[] = [];
  if (!dishes.length) return ["No catalog dishes to verify"];
  if (/\bchicken biryani\b/i.test(request) &&
      !dishes.every(d => /\bchicken\b/i.test(d.name) && /\bbiryani\b/i.test(d.name))) {
    reasons.push("Expected chicken biryani");
  }
  if (/\bdessert\b/i.test(request) && cuisine !== "Desserts") reasons.push("Expected a dessert");
  if (/\bspicy\b/i.test(request) && !dishes.some(d => d.spice_level >= 3)) reasons.push("Expected spicy food");
  if (/\b(mild|light)\b/i.test(request) && dishes.some(d => d.spice_level > 2)) reasons.push("Expected mild food");
  const minutes = request.match(/(\d+)\s*minutes?/i);
  if (minutes && (!eta || eta > Number(minutes[1]))) reasons.push("Requested ETA not satisfied");
  return reasons;
}

export function meaningfulQuestion(reply: string): boolean {
  return /\b(what|which|would|prefer|like|want|budget|cuisine|dish|meal|quantity|kya|kaunsa|kitna|chahiye)\b[^?]*\?/i.test(reply)
    && reply.trim().split(/\s+/).length >= 3;
}

export function explainsConflict(reply: string, allergens: string[]): boolean {
  const aliases: Record<string, RegExp> = {
    egg: /\beggs?\b/i, shellfish: /\b(shellfish|prawns?|shrimp)\b/i, soy: /\b(soya?|tofu)\b/i,
  };
  return allergens.some(a => aliases[a]?.test(reply) || reply.toLowerCase().includes(a)) &&
    /\b(allerg\w*|conflict\w*|cannot|can't|unsafe|avoid|instead|alternative\w*|contains?|without|no safe|free)\b/i.test(reply);
}
