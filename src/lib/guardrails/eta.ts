import type { OrderStatus } from "@/db/schema";
import { MIN_TRAVEL_MINUTES, MINUTES_PER_KM } from "@/lib/constants";

const EARTH_RADIUS_KM = 6371;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

export function computeDistanceKm(
  restLat: number,
  restLng: number,
  userLat: number,
  userLng: number
): number {
  return Number(haversineKm(restLat, restLng, userLat, userLng).toFixed(2));
}

export function computeTravelMinutes(distanceKm: number): number {
  return Math.max(MIN_TRAVEL_MINUTES, Math.round(distanceKm * MINUTES_PER_KM));
}

export function computeSingleDishEta(prepMinutes: number, travelMinutes: number): number {
  return prepMinutes + travelMinutes;
}

export function computeRestaurantEta(prepMinutesList: number[], travelMinutes: number): number {
  if (prepMinutesList.length === 0) {
    return travelMinutes;
  }
  return Math.min(...prepMinutesList) + travelMinutes;
}

export function computeCartEta(prepMinutesList: number[], travelMinutes: number): number {
  if (prepMinutesList.length === 0) {
    return travelMinutes;
  }
  return Math.max(...prepMinutesList) + travelMinutes;
}

export function computeDecayingOrderEta(params: {
  status: OrderStatus;
  baseEtaMinutes: number;
  placedAt: Date;
  deliveredAt: Date;
  now?: Date;
}): number | null {
  if (params.status === "DELIVERED") {
    return 0;
  }
  if (params.status === "CANCELLED") {
    return null;
  }
  const nowMs = (params.now ?? new Date()).getTime();
  const placedAtMs = params.placedAt.getTime();
  const deliveredAtMs = params.deliveredAt.getTime();
  const remaining = Math.max(0, deliveredAtMs - nowMs);
  const total = Math.max(1, deliveredAtMs - placedAtMs);
  return Math.max(1, Math.ceil((params.baseEtaMinutes * remaining) / total));
}
