import { expect, it } from "vitest";
import { parseClaudeAccount } from "../../src/adapters/claudeAccount.js";

it("keeps exactly the two account fields, whatever else hides under allowed or empty keys", () => {
  const text = JSON.stringify({
    userID: "secret-user-id",
    "": { emailAddress: "root-empty@example.com" },
    projects: { "/home/dev/secret-repo": { oauthAccount: { billingType: "nested-in-projects" } } },
    oauthAccount: {
      emailAddress: "person@example.com",
      billingType: "stripe_subscription",
      subscriptionCreatedAt: "2026-08-10T15:04:05.000Z",
      "": { emailAddress: "empty-key@example.com", billingType: "nested-under-empty" },
      oauthAccount: { organizationName: "Secret Org", billingType: "nested-account" },
      billingDetails: { billingType: "nested-details" },
    },
  });
  expect(parseClaudeAccount(text)).toEqual({
    billingType: "stripe_subscription",
    subscriptionCreatedAt: "2026-08-10T15:04:05.000Z",
  });
  expect(parseClaudeAccount(JSON.stringify({ oauthAccount: { billingType: 3 } }))).toEqual({});
  expect(parseClaudeAccount("[]")).toEqual({});
});
