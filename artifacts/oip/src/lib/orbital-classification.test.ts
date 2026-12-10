import test from "node:test";
import assert from "node:assert/strict";
import {
  getObjectTypeBadgeClass,
  getObjectTypeHexColor,
  matchesCategoryFilter,
  normalizeTrackedObjectType,
} from "./orbital-classification.ts";

test("Live 3D viewer preserves all five object classifications without coercing UNKNOWN or PAYLOAD to DEBRIS", () => {
  assert.equal(normalizeTrackedObjectType(undefined, "satellites"), "ACTIVE");
  assert.equal(normalizeTrackedObjectType("ACTIVE", "satellites"), "ACTIVE");
  assert.equal(normalizeTrackedObjectType("PAYLOAD", "debris"), "PAYLOAD");
  assert.equal(normalizeTrackedObjectType("DEBRIS", "debris"), "DEBRIS");
  assert.equal(normalizeTrackedObjectType("ROCKET BODY", "debris"), "ROCKET BODY");
  assert.equal(normalizeTrackedObjectType("ROCKET_BODY", "debris"), "ROCKET BODY");
  assert.equal(normalizeTrackedObjectType("UNKNOWN", "debris"), "UNKNOWN");
  assert.equal(normalizeTrackedObjectType(null, "debris"), "UNKNOWN");
  assert.equal(normalizeTrackedObjectType("UNRECOGNIZED_CLASS", "debris"), "UNKNOWN");

  const classes = ["ACTIVE", "PAYLOAD", "DEBRIS", "ROCKET BODY", "UNKNOWN"] as const;
  for (const c of classes) {
    assert.equal(matchesCategoryFilter(c, "ALL"), true);
    assert.ok(getObjectTypeHexColor(c).startsWith("#"));
    assert.ok(getObjectTypeBadgeClass(c).length > 0);
  }

  assert.equal(matchesCategoryFilter("PAYLOAD", "PAYLOAD"), true);
  assert.equal(matchesCategoryFilter("PAYLOAD", "DEBRIS"), false);
  assert.equal(matchesCategoryFilter("UNKNOWN", "UNKNOWN"), true);
  assert.equal(matchesCategoryFilter("UNKNOWN", "DEBRIS"), false);
  assert.equal(matchesCategoryFilter("ROCKET BODY", "ROCKET_BODY"), true);

  const distinctColors = new Set(classes.map((c) => getObjectTypeHexColor(c)));
  assert.equal(distinctColors.size, 5);
});
