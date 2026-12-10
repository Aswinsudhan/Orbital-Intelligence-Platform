export type TrackedObjectType = "ACTIVE" | "PAYLOAD" | "DEBRIS" | "ROCKET BODY" | "UNKNOWN";

export type CategoryFilter =
  | "ALL"
  | "ACTIVE"
  | "PAYLOAD"
  | "DEBRIS"
  | "ROCKET_BODY"
  | "UNKNOWN";

/**
 * Normalize backend object classification without coercing UNKNOWN or PAYLOAD into DEBRIS.
 * Missing or unrecognized values fall back safely to UNKNOWN (or ACTIVE for /api/satellites
 * records when objectType is omitted).
 */
export function normalizeTrackedObjectType(
  rawType: unknown,
  source: "satellites" | "debris",
): TrackedObjectType {
  if (rawType === null || rawType === undefined || String(rawType).trim() === "") {
    return source === "satellites" ? "ACTIVE" : "UNKNOWN";
  }

  const normalized = String(rawType).trim().toUpperCase().replace(/_/g, " ");
  switch (normalized) {
    case "ACTIVE":
      return "ACTIVE";
    case "PAYLOAD":
    case "PAY":
      return "PAYLOAD";
    case "DEBRIS":
    case "DEB":
      return "DEBRIS";
    case "ROCKET BODY":
    case "R/B":
      return "ROCKET BODY";
    case "UNKNOWN":
    case "TBA":
      return "UNKNOWN";
    default:
      return "UNKNOWN";
  }
}

export function matchesCategoryFilter(
  objectType: TrackedObjectType,
  filter: CategoryFilter,
): boolean {
  if (filter === "ALL") return true;
  if (filter === "ROCKET_BODY") return objectType === "ROCKET BODY";
  return objectType === filter;
}

export function getObjectTypeHexColor(objectType: TrackedObjectType): string {
  switch (objectType) {
    case "ACTIVE":
      return "#00f0ff";
    case "PAYLOAD":
      return "#22c55e";
    case "DEBRIS":
      return "#f97316";
    case "ROCKET BODY":
      return "#ec4899";
    case "UNKNOWN":
    default:
      return "#94a3b8";
  }
}

export function getObjectTypeBadgeClass(objectType: TrackedObjectType): string {
  switch (objectType) {
    case "ACTIVE":
      return "border-cyan-500 text-cyan-400 bg-cyan-950/40";
    case "PAYLOAD":
      return "border-emerald-500 text-emerald-400 bg-emerald-950/40";
    case "DEBRIS":
      return "border-orange-500 text-orange-400 bg-orange-950/40";
    case "ROCKET BODY":
      return "border-pink-500 text-pink-400 bg-pink-950/40";
    case "UNKNOWN":
    default:
      return "border-slate-500 text-slate-300 bg-slate-800/60";
  }
}
