import assert from "node:assert/strict";
import test from "node:test";
import { matchPersonByExactPhone, normalizePhone } from "../src/phone.js";

const external = ["+1", "202", "555", "0123"].join("");
const national = ["202", "555", "0123"].join("");
const otherExternal = ["+1", "202", "555", "0199"].join("");

test("normalizes E.164 and national numbers with configured metadata", () => {
  assert.equal(normalizePhone(["+1", " 202-", "555-", "0123"].join(""), "NL"), external);
  assert.equal(normalizePhone(national, "NL", "+1", "US"), external);
});

test("matches exactly across primary and additional Person phones", () => {
  const people = [
    {
      id: "person-1",
      companyId: "company-1",
      phones: {
        primaryPhoneNumber: ["202", "555", "0100"].join(""),
        primaryPhoneCallingCode: "+1",
        primaryPhoneCountryCode: "US",
        additionalPhones: [{ number: national, callingCode: "+1", countryCode: "US" }],
      },
    },
  ];
  assert.deepEqual(matchPersonByExactPhone(external, people, "NL"), {
    companyId: "company-1",
    matchStatus: "MATCHED",
    personId: "person-1",
  });
});

test("zero, multiple, and anonymous matches stay unlinked", () => {
  const duplicatePhone = {
    primaryPhoneNumber: national,
    primaryPhoneCallingCode: "+1",
    primaryPhoneCountryCode: "US",
    additionalPhones: null,
  };
  const people = [
    { id: "person-1", companyId: "company-1", phones: duplicatePhone },
    { id: "person-2", companyId: null, phones: duplicatePhone },
  ];
  assert.deepEqual(matchPersonByExactPhone(otherExternal, people, "NL"), {
    companyId: null, matchStatus: "NO_MATCH", personId: null,
  });
  assert.deepEqual(matchPersonByExactPhone(external, people, "NL"), {
    companyId: null, matchStatus: "AMBIGUOUS", personId: null,
  });
  assert.deepEqual(matchPersonByExactPhone(null, people, "NL"), {
    companyId: null, matchStatus: "ANONYMOUS", personId: null,
  });
});
