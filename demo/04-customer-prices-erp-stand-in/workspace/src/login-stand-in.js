"use strict";

/**
 * LOGIN / SINGLE SIGN-ON STAND-IN.
 *
 * Replaces the real login provider that tells the shop who is logged in
 * (needed for R2: "Logged-in distributors see their customer-specific price").
 * It never contacts a real identity provider. All users and session tokens
 * are fictional example data.
 *
 * Interface:
 *   getCurrentUser(sessionToken) -> { id, role, customerId } | null
 *   (null means "not logged in")
 */

const DEFAULT_SESSIONS = {
  "fake-session-distributor-1": { id: "demo-user-1", role: "distributor", customerId: "FAKE-CUST-0001" },
  "fake-session-distributor-2": { id: "demo-user-2", role: "distributor", customerId: "FAKE-CUST-0002" },
  "fake-session-consumer-1": { id: "demo-user-3", role: "consumer", customerId: null },
};

function createLoginStandIn(sessions) {
  const store = sessions || DEFAULT_SESSIONS;
  return {
    getCurrentUser(sessionToken) {
      if (typeof sessionToken !== "string") return null;
      if (!Object.prototype.hasOwnProperty.call(store, sessionToken)) return null;
      const user = store[sessionToken];
      return { id: user.id, role: user.role, customerId: user.customerId };
    },
  };
}

module.exports = { createLoginStandIn, DEFAULT_SESSIONS };
